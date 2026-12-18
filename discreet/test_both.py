"""Run the full suite in a new local PostgreSQL cluster and temporary SQLite files."""

import os
import subprocess
import sys
import tempfile
from pathlib import Path


def main() -> None:
    # Use an intentionally short socket name. Never use an existing database.
    with tempfile.TemporaryDirectory(
        prefix="mem-", dir=os.environ.get("MEMORY_TMP")
    ) as folder:
        root = Path(folder).resolve()
        if len(os.fsencode(root)) > 86 or any(c in str(root) for c in ", '"):
            raise ValueError(
                "Set MEMORY_TMP to a short, space-free path for a Unix socket"
            )
        env = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
        env.update(PGHOST=str(root), MEMORY_TEST_PG="1", PGDATA=str(root / "cluster"))

        def run(*args: str) -> None:
            subprocess.run(args, check=True, env=env, cwd=Path(__file__).parent)

        run(
            "initdb",
            "--no-locale",
            "-E",
            "UTF8",
            "--auth-local=trust",
            "--auth-host=reject",
        )
        run(
            "pg_ctl",
            "-l",
            str(root / "server.log"),
            "-o",
            f"-c listen_addresses='' -k {root}",
            "-w",
            "start",
        )
        try:
            run(sys.executable, "-m", "unittest", "discover", "-s", "tests")
        finally:
            run("pg_ctl", "-m", "fast", "-w", "stop")


if __name__ == "__main__":
    main()
