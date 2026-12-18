"""One hop of a company tree. Private conversations cannot be queried here."""

from dataclasses import asdict, dataclass
from hashlib import sha256
from itertools import combinations

from .effects import Effects
from .store import Conflict, Entry, View, encode


@dataclass(frozen=True)
class Knowledge:
    status: str
    value: str | None
    speakers: tuple[str, ...] = ()
    revision: str = ""


class Memory(Effects):
    def learn(self, item: Entry, *, company_record: bool = False) -> None:
        """Input is the trusted adapter's classification and minimized work statement.
        A source is the original observation identity, also for a forwarded copy.
        """
        if item.private:
            if company_record or item.speaker != item.space:
                raise PermissionError("invalid private origin")
            self.record(item)
            return
        if item.kind != "semantic" or item.replaces or item.link or item.support:
            raise ValueError("expected one independently attributed, atomic work claim")
        if not all(
            (item.id, item.value, item.speaker, item.source, item.subject, item.field)
        ):
            raise ValueError("missing claim or attribution")

        with self._transaction(write=True):
            team = self._teams().get(item.space)
            if not team or (not company_record and item.speaker not in team[1]):
                raise PermissionError("no department grant")
            if self._sql(
                "SELECT 1 FROM memory_blocks WHERE box=? AND source=?", item.source
            ).fetchone():
                raise Conflict("source withdrawn")
            body = encode(asdict(item))
            old = self._sql(
                "SELECT payload,official FROM memory_learnings WHERE box=? AND id=?",
                item.id,
            ).fetchone()
            if old:
                if old != (body, int(company_record)):
                    raise Conflict("conflicting attribution")
                return
            # Reconsider even if a dispute is later withdrawn and the surviving
            # evidence IDs happen to match a historical publication.
            self._sql(
                "DELETE FROM memory_publications WHERE box=? AND team=? AND subject=? AND field=?",
                item.space,
                item.subject,
                item.field,
            )
            self._sql(
                "INSERT INTO memory_learnings VALUES (?,?,?,?,?)",
                item.id,
                item.space,
                body,
                int(company_record),
            )

    def _knowledge(
        self, team: str, subject: str, field: str, at: int
    ) -> Knowledge | None:
        rows = self._sql(
            """SELECT l.payload,l.official FROM memory_learnings l
                         WHERE l.box=? AND l.team=? ORDER BY l.id""",
            team,
        )
        blocked = {
            r[0] for r in self._sql("SELECT source FROM memory_blocks WHERE box=?")
        }
        items = []
        official = False
        for payload, record in rows:
            x = Entry.decode(payload)
            if (x.subject, x.field) != (subject, field) or x.source in blocked:
                continue
            if x.start <= at and (x.until is None or at < x.until):
                items.append(x)
                official = official or bool(record)
        if not items:
            return None
        speakers = tuple(sorted({x.speaker for x in items}))

        rev = sha256(encode([x.id for x in items]).encode()).hexdigest()
        if len({x.value for x in items}) > 1:
            return Knowledge("disputed", None, speakers, rev)
        backed = official or any(
            a.speaker != b.speaker and a.source != b.source
            for a, b in combinations(items, 2)
        )
        return Knowledge("fact" if backed else "claim", items[0].value, speakers, rev)

    def knowledge(
        self, view: View, team: str, subject: str, field: str, *, at: int
    ) -> Knowledge | None:
        with self._transaction():
            membership = self._teams().get(team)
            if (
                not membership
                or view.actor not in membership[1]
                or view.destination not in (None, team)
            ):
                return None
            data = self._knowledge(team, subject, field, at)
            if view.actor == membership[0] and view.destination is None:
                return data
            if (
                data
                and data.status == "fact"
                and self._sql(
                    """SELECT 1 FROM memory_publications WHERE box=? AND team=? AND subject=?
                   AND field=? AND digest=?""",
                    team,
                    subject,
                    field,
                    data.revision,
                ).fetchone()
            ):
                return Knowledge(data.status, data.value)
            return None

    def publish(
        self,
        team: str,
        subject: str,
        field: str,
        *,
        actor: str,
        expected: Knowledge,
        at: int,
    ) -> None:
        """Trusted human action. Only the exact supported statement is released."""
        with self._transaction(write=True):
            membership = self._teams().get(team)
            if not membership or actor != membership[0]:
                raise PermissionError("requires department head")
            current = self._knowledge(team, subject, field, at)
            if current != expected or not current or current.status != "fact":
                raise Conflict("requires current corroborated fact")
            self._sql(
                """INSERT INTO memory_publications VALUES (?,?,?,?,?,?)
                       ON CONFLICT(box,team,subject,field) DO UPDATE SET
                       digest=excluded.digest, head=excluded.head""",
                team,
                subject,
                field,
                current.revision,
                actor,
            )
