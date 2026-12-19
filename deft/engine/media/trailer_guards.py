"""Exercise Blender output refusals on disposable copies of this run's generated files."""
import fcntl
from hashlib import sha256
import os
from pathlib import Path
from shutil import copyfile
from tempfile import TemporaryDirectory


def check_retries(root, blender, protected):
    passed = []
    with TemporaryDirectory(dir=root) as directory:
        lab = Path(directory)
        for name in protected:
            copyfile(root/name, lab/name)

        def contents():
            files = {}
            for path in lab.rglob('*'):
                key = str(path.relative_to(lab))
                if path.is_symlink():
                    files[key] = ('link', path.readlink())
                elif path.is_dir():
                    files[key] = 'directory'
                else:
                    files[key] = sha256(path.read_bytes()).hexdigest()
            return files

        def refuse(label, mode, project, error, *, mix=False):
            before = contents()
            blender(mode, project, cwd=lab, refusal=error, mix=mix)
            if before != contents():
                raise RuntimeError(f'{label} changed files on refusal')
            passed.append(label)

        fd = os.open(lab, os.O_RDONLY | os.O_DIRECTORY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            refuse('busy-directory', 'check', 'review.blend', 'Fixture directory is busy')
        finally:
            os.close(fd)

        refuse('existing-rough', 'seed', None, 'Destination already exists: rough.blend')
        refuse('existing-review', 'edit', 'rough.blend', 'Destination already exists: review.blend')
        refuse('wrong-project', 'check', 'rough.blend', 'Expected review.blend, got rough.blend')

        for mode, project in [('control','rough.blend'), ('check','review.blend')]:
            mix = lab/f'{mode}.wav'
            mix.write_bytes(b'protected mix')
            refuse('existing-'+mix.name, mode, project, 'Mix already exists', mix=True)
            before = contents()
            blender(mode, project, cwd=lab)
            name = mode+'.json'
            before[name] = sha256((root/name).read_bytes()).hexdigest()
            if contents() != before:
                raise RuntimeError(f'{mode} must write only its snapshot')
            passed.append('json-only-'+mode)
            mix.unlink()
            refuse('existing-'+name, mode, project, 'Destination already exists: '+name, mix=True)

        frames = lab/'frames'
        target = lab/'elsewhere'
        target.mkdir()
        frames.symlink_to(target, target_is_directory=True)
        refuse('linked-frames', 'render', 'review.blend', 'Invalid frames directory')
        frames.unlink()
        frames.mkdir()
        (frames/'cut-0001.png').write_bytes(b'protected frame')
        refuse('existing-frame', 'render', 'review.blend', 'frames directory must be empty')

        # A correct filename is insufficient if it holds the old cut.
        copyfile(lab/'rough.blend', lab/'review.blend')
        refuse('stale-review', 'render', 'review.blend', 'Bad layout on Shot1')
    return passed
