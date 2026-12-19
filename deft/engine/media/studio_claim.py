"""One durable reservation per independently supplied studio handoff digest."""
from contextlib import contextmanager
import os
from pathlib import Path
import re
import stat


@contextmanager
def _open_root(root):
    # O_NOFOLLOW guards only the last component of each open.
    flags = os.O_DIRECTORY | os.O_NOFOLLOW
    fd = None
    try:
        for index, part in enumerate(root.parts):
            parent = fd
            # Only the final directory needs a readable descriptor for fsync.
            access = os.O_RDONLY if index == len(root.parts) - 1 else getattr(os, 'O_PATH', os.O_RDONLY)
            fd = os.open(part, access | flags, dir_fd=parent)
            if parent is not None:
                os.close(parent)
        info = os.fstat(fd)
        if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
            raise ValueError('Claim root must be owned by the current user with mode 0700')
        yield fd
    finally:
        if fd is not None:
            os.close(fd)


def reserve(root: Path, pin: str) -> Path:
    """Claim once. A failure after mkdir leaves the pin consumed."""
    if not isinstance(root, Path) or root.anchor != '/' or '..' in root.parts:
        raise ValueError('Expected a canonical absolute claim root')
    if type(pin) is not str or not re.fullmatch(r'[0-9a-f]{64}', pin):
        raise ValueError('Expected a lowercase SHA-256 digest')

    with _open_root(root) as fd:
        # mkdir is the only claim operation. Never clean up or reuse an entry.
        os.mkdir(pin, mode=0o700, dir_fd=fd)
        os.fsync(fd)
        claim = os.stat(pin, dir_fd=fd, follow_symlinks=False)
        if (not stat.S_ISDIR(claim.st_mode) or claim.st_uid != os.getuid()
                or stat.S_IMODE(claim.st_mode) != 0o700):
            raise OSError('Unexpected claim directory ownership or mode')
        # Do not return a path through a root replaced during the reservation.
        with _open_root(root) as current:
            if not os.path.sameopenfile(fd, current):
                raise OSError('Claim root changed during reservation')
    return root / pin
