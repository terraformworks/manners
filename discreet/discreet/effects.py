"""The only destination in this offline pilot is a table in the fixture."""

import json
from dataclasses import asdict, dataclass
from hashlib import sha256

from .retrieval import Recall
from .store import Conflict, View, encode


@dataclass(frozen=True)
class Draft:
    box: str
    actor: str
    destination: str
    generation: int
    slot: str
    action: str
    fields: tuple[tuple[str, str], ...]
    versions: tuple[str, ...]
    text: str
    expires: int
    procedure: tuple[str, str] | None
    procedure_version: str | None

    def digest(self) -> str:
        return sha256(encode(asdict(self)).encode()).hexdigest()


class Effects(Recall):
    def stop(self) -> None:
        with self._transaction(write=True):
            self._sql("INSERT INTO memory_stops VALUES (?) ON CONFLICT DO NOTHING")
            self._sql("DELETE FROM memory_approvals WHERE box=?")

    def resume(self) -> None:
        with self._transaction(write=True):
            self._sql("DELETE FROM memory_stops WHERE box=?")

    def _render(
        self,
        view: View,
        slot: str,
        action: str,
        fields: tuple[tuple[str, str], ...],
        at: int,
        expires: int,
        procedure: tuple[str, str] | None = None,
    ) -> Draft:
        if self._sql("SELECT 1 FROM memory_stops WHERE box=?").fetchone():
            raise Conflict("dispatch stopped")
        if (
            not view.destination
            or not slot
            or not fields
            or action != "notice"
            or at >= expires
        ):
            raise Conflict("invalid or expired notice")
        team = self._sql(
            "SELECT generation FROM memory_teams WHERE box=? AND team=?",
            view.destination,
        ).fetchone()
        if not team:
            raise Conflict("destination unavailable")
        eligible = {
            s: self._visible(view, at, subject=s)
            for s in dict.fromkeys(s for s, _ in fields)
        }
        selected = []
        for subject, field in fields:
            hits = [
                x
                for x in eligible[subject].values()
                if x.subject == subject and x.field == field and x.kind == "semantic"
            ]
            if len(hits) != 1:
                raise Conflict("missing or ambiguous field")
            selected.append(hits[0])
        guidance = self._rules(view, *procedure, at) if procedure else None
        if procedure and (
            not guidance or procedure[0] not in {x.subject for x in selected}
        ):
            raise Conflict("no applicable guidance")
        return Draft(
            self.box,
            view.actor,
            view.destination,
            team[0],
            slot,
            action,
            fields,
            tuple(x.id for x in selected),
            "\n".join(f"{x.subject} {x.field}: {x.value}" for x in selected),
            expires,
            procedure,
            guidance.id if guidance else None,
        )

    def prepare(
        self,
        view: View,
        slot: str,
        action: str,
        fields: list[tuple[str, str]],
        *,
        at: int,
        expires: int,
        procedure: tuple[str, str] | None = None,
    ) -> Draft:
        with self._transaction():
            return self._render(
                view, slot, action, tuple(fields), at, expires, procedure
            )

    def _current(self, d: Draft, at: int) -> bool:
        try:
            return d == self._render(
                View(d.actor, d.destination),
                d.slot,
                d.action,
                d.fields,
                at,
                d.expires,
                d.procedure,
            )
        except Conflict:
            return False

    def approve(self, d: Draft, *, actor: str, at: int) -> None:
        """Trusted human approval input. The fixture assigns this right to the head."""
        with self._transaction(write=True):
            team = self._teams().get(d.destination)
            if not team or actor != team[0]:
                raise PermissionError("requires current head")
            if not self._current(d, at) or self._spent(d.slot):
                raise Conflict("stale draft or spent occurrence")
            self._sql(
                """INSERT INTO memory_approvals VALUES (?,?,?,?)
                      ON CONFLICT(box,slot) DO UPDATE SET digest=excluded.digest, approver=excluded.approver""",
                d.slot,
                d.digest(),
                actor,
            )

    def _spent(self, slot: str) -> bool:
        return bool(
            self._sql(
                "SELECT 1 FROM simulated_receipts WHERE box=? AND slot=?", slot
            ).fetchone()
        )

    def dispatch(self, d: Draft, *, at: int, lose_receipt: bool = False) -> str:
        """Reserve and record one simulated effect. Never contacts a channel."""
        with self._transaction(write=True):
            approval = self._sql(
                "SELECT digest FROM memory_approvals WHERE box=? AND slot=?", d.slot
            ).fetchone()
            if (
                not approval
                or approval[0] != d.digest()
                or self._spent(d.slot)
                or not self._current(d, at)
            ):
                return "hold"
            outcome = "uncertain" if lose_receipt else "confirmed"
            self._sql(
                "INSERT INTO simulated_receipts VALUES (?,?,?,?)",
                d.slot,
                encode(asdict(d)),
                outcome,
            )
            self._sql("DELETE FROM memory_approvals WHERE box=? AND slot=?", d.slot)
            return outcome

    def deliveries(self) -> list[Draft]:
        """Test oracle for the simulated destination only, never exposed to readers."""
        rows = []
        for (raw,) in self._sql(
            "SELECT payload FROM simulated_receipts WHERE box=? ORDER BY slot"
        ):
            values = json.loads(raw)
            values["fields"] = tuple(tuple(pair) for pair in values["fields"])
            values["versions"] = tuple(values["versions"])
            if values["procedure"]:
                values["procedure"] = tuple(values["procedure"])
            rows.append(Draft(**values))
        return rows
