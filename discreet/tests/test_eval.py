import unittest

from discreet.evaluate import measure


class EvaluationTest(unittest.TestCase):
    def test_ranking_before_scoring(self):
        arms = {
            "t": {"files": {"A": ["same reminder", "new plan"]}},
            "c": {"files": {"A": ["same reminder", "other plan"]}},
        }
        pairs = [dict(**arms, subject="A", request="same", case="one")]
        vectors = {
            "same": [1, 0],
            "same reminder": [0, 1],
            "new plan": [1, 0],
            "other plan": [1, 0],
        }
        result = measure(pairs, vectors, k=1)
        self.assertEqual(result["lexical"]["identical_pairs"], 1)
        self.assertEqual(result["dense"]["both_updates"], 1)
        self.assertEqual(result["lexical"]["changed_update"], 0)

    def test_known_subject_excludes_high_scoring_unrelated_document(self):
        item = {
            "subject": "A",
            "request": "extension",
            "case": "one",
            "t": {"files": {"A": ["extension accepted"], "B": ["extension extension"]}},
            "c": {"files": {"A": ["extension denied"], "B": ["extension extension"]}},
        }
        with_file = measure([item], {}, k=1)
        without_file = measure([item], {}, k=1, all_files=True)
        self.assertEqual(with_file["lexical"]["both_updates"], 1)
        self.assertEqual(without_file["lexical"]["both_updates"], 0)
