"""CU lead contract, 13 Dec 2026: independent synthetic handoff checks, no Blender."""
from hashlib import sha256
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from roll_brief import BRIEFS


class StudioHandoffTests(unittest.TestCase):
    def setUp(self):
        # Import failure remains a failure until the separately owned reader lands.
        from studio_handoff import read_handoff
        self.read_handoff = read_handoff
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.path = self.root / 'handoff.json'

    def packet(self, case='linger'):
        return {
            'version': 1,
            'generation': '01234567-89ab-4cde-8fab-0123456789ab',
            'revision': 1,
            'before': 180,
            'after': {'linger': 186, 'sooner': 174}[case],
            'fps': 30,
            'total': 360,
            'request': BRIEFS[case][0],
            'waveformSha256': sha256(b'synthetic illustrative waveform').hexdigest(),
        }

    @staticmethod
    def encode(packet):
        return json.dumps(packet, ensure_ascii=False, separators=(',', ':')).encode('utf-8')

    def store(self, raw):
        self.path.write_bytes(raw)
        return sha256(raw).hexdigest()

    def reject_raw(self, raw, case='linger'):
        pin = self.store(raw)
        with self.assertRaises(ValueError):
            self.read_handoff(self.path, pin, case)

    def reject_packet(self, packet, case='linger'):
        self.reject_raw(self.encode(packet), case)

    def test_both_named_cases_return_exact_dict_without_touching_input(self):
        for case in ('linger', 'sooner'):
            with self.subTest(case=case):
                expected = self.packet(case)
                raw = self.encode(expected)
                pin = self.store(raw)
                actual = self.read_handoff(self.path, pin, case)
                self.assertIs(type(actual), dict)
                self.assertEqual(actual, expected)
                self.assertEqual(set(actual), set(expected))
                for field in ('version', 'revision', 'before', 'after', 'fps', 'total'):
                    self.assertIs(type(actual[field]), int)
                self.assertEqual(self.path.read_bytes(), raw)
                self.assertEqual(list(self.root.iterdir()), [self.path])

    def test_json_layout_is_not_canonicalized_before_checking_pin(self):
        packet = self.packet()
        raw = ('\n' + json.dumps(dict(reversed(list(packet.items()))), indent=2) + '\n').encode()
        pin = self.store(raw)
        self.assertEqual(self.read_handoff(self.path, pin, 'linger'), packet)
        self.store(self.encode(packet))  # same meaning, different bytes
        with self.assertRaises(ValueError):
            self.read_handoff(self.path, pin, 'linger')

    def test_exact_byte_limit_including_whitespace(self):
        packet = self.packet()
        raw = self.encode(packet)
        self.assertLess(len(raw), 2048)
        boundary = raw + b' ' * (2048 - len(raw))
        pin = self.store(boundary)
        self.assertEqual(self.read_handoff(self.path, pin, 'linger'), packet)
        self.reject_raw(boundary + b' ')
        self.reject_raw(b' ' * 4096)

    def test_duplicate_fields_even_equal_values_are_rejected(self):
        packet = self.packet()
        raw = self.encode(packet)
        for field, value in packet.items():
            with self.subTest(field=field):
                duplicate = self.encode({field: value})[1:-1]
                self.reject_raw(raw[:-1] + b',' + duplicate + b'}')
        # Escaped and literal spellings are the same JSON member name.
        self.reject_raw(raw[:-1] + b',"\\u0076ersion":1}')
        self.reject_raw(b'{"after":174,' + raw[1:])

    def test_exact_nine_fields_no_browser_permission_or_embedded_pin(self):
        for field in self.packet():
            with self.subTest(missing=field):
                packet = self.packet()
                del packet[field]
                self.reject_packet(packet)
        for field in ('approved', 'pin', 'case', 'action', 'save', 'unexpected'):
            with self.subTest(extra=field):
                self.reject_packet({**self.packet(), field: True})

    def test_numeric_contract_rejects_bool_float_strings_and_null(self):
        for field in ('version', 'revision', 'before', 'after', 'fps', 'total'):
            expected = self.packet()[field]
            for value in (True, False, float(expected), str(expected), None, [], {}):
                with self.subTest(field=field, value=value):
                    self.reject_packet({**self.packet(), field: value})

    def test_wrong_revision_dimensions_and_forged_targets(self):
        for field, values in {
            'version': (0, 2), 'revision': (0, 2), 'before': (174, 179, 186),
            'after': (0, 174, 180, 185, 187, 240), 'fps': (24, 60), 'total': (359, 361),
        }.items():
            for value in values:
                with self.subTest(field=field, value=value):
                    self.reject_packet({**self.packet(), field: value})
        self.reject_packet({**self.packet('sooner'), 'after': 186}, 'sooner')

    def test_uuid_must_be_canonical_lowercase_v4_with_rfc_variant(self):
        valid = self.packet()['generation']
        for value in ('', valid.upper(), valid.replace('-', ''), '{' + valid + '}',
                      valid.replace('-4cde-', '-1cde-'), valid.replace('-8fab-', '-7fab-'),
                      valid.replace('-8fab-', '-cfab-'), '00000000-0000-0000-0000-000000000000',
                      valid + '\n', None, 4):
            with self.subTest(value=value):
                self.reject_packet({**self.packet(), 'generation': value})
        for variant in ('8', '9', 'a', 'b'):
            packet = {**self.packet(), 'generation': valid.replace('-8fab-', '-' + variant + 'fab-')}
            pin = self.store(self.encode(packet))
            self.assertEqual(self.read_handoff(self.path, pin, 'linger'), packet)

    def test_waveform_digest_format_is_strict(self):
        for value in ('', 'a' * 63, 'a' * 65, 'g' * 64, 'A' * 64,
                      'a' * 64 + '\n', None, [], 1):
            with self.subTest(value=value):
                self.reject_packet({**self.packet(), 'waveformSha256': value})

    def test_request_is_exact_and_cannot_choose_the_trusted_case(self):
        brief = BRIEFS['linger'][0]
        for request in (brief + ' ', brief.lower(), brief + '\n', '', None, [],
                        BRIEFS['sooner'][0], BRIEFS['unclear'][0], 'Move the cut 6 frames later'):
            with self.subTest(request=request):
                self.reject_packet({**self.packet(), 'request': request})
        self.reject_packet(self.packet('linger'), 'sooner')
        self.reject_packet(self.packet('sooner'), 'linger')
        for case in ('unclear', 'unknown', '', 'LINGER'):
            with self.subTest(case=case):
                self.reject_packet(self.packet(), case)

    def test_expected_pin_is_separate_strict_and_matches_exact_bytes(self):
        raw = self.encode(self.packet())
        pin = self.store(raw)
        for bad in ('', '0' * 64, pin[:-1], pin + '0', pin.upper(), 'g' * 64, pin + '\n'):
            with self.subTest(pin=bad):
                with self.assertRaises(ValueError):
                    self.read_handoff(self.path, bad, 'linger')
        changed = {**self.packet(), 'generation': 'fedcba98-7654-4321-9abc-0123456789ab'}
        self.store(self.encode(changed))
        with self.assertRaises(ValueError):
            self.read_handoff(self.path, pin, 'linger')

    def test_nesting_within_limit_fails_as_invalid_data(self):
        self.reject_raw(b'[' * 1024 + b']' * 1024)

    def test_invalid_encoding_json_shape_nonfinite_and_trailing_data(self):
        for raw in (b'', b'\xff', b'{', b'null', b'[]', b'1', b'"text"', b'{}',
                    self.encode(self.packet()) + b'{}', self.encode(self.packet()) + b'\x00'):
            with self.subTest(raw=raw):
                self.reject_raw(raw)
        for token in (b'NaN', b'Infinity', b'-Infinity'):
            raw = self.encode(self.packet()).replace(b'"revision":1', b'"revision":' + token)
            self.reject_raw(raw)

    def test_symlink_is_refused_even_with_valid_target_and_pin(self):
        raw = self.encode(self.packet())
        pin = self.store(raw)
        link = self.root / 'linked.json'
        link.symlink_to(self.path)
        with self.assertRaises((ValueError, OSError)):
            self.read_handoff(link, pin, 'linger')
        self.assertTrue(link.is_symlink())
        self.assertEqual(self.path.read_bytes(), raw)

    def test_missing_file_and_directory_fail_without_side_effects(self):
        for path in (self.root / 'missing.json', self.root):
            with self.subTest(path=path):
                with self.assertRaises((ValueError, OSError)):
                    self.read_handoff(path, 'a' * 64, 'linger')
        self.assertEqual(list(self.root.iterdir()), [])


if __name__ == '__main__':
    unittest.main()
