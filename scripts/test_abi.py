#!/usr/bin/env python3
"""Tests for abi.py's classification of a manifest change.

    python3 scripts/test_abi.py
"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import abi  # noqa: E402

INFO = "type TA_Info sizeof=24 type:int=0 name:const_char_*=8 flags:int=16"


def manifest(*surface: str) -> str:
    return "\n".join(["format %d" % abi.FORMAT, abi.CI_PLATFORM, "version-info 5:0:1",
                      "function int TA_F(int)"] + list(surface)) + "\n"


class ComputeTriple(unittest.TestCase):
    def classify(self, new: str) -> tuple:
        what, triple, lost = abi.compute_triple(manifest(INFO), manifest(new))
        return what, triple, lost

    def test_unchanged(self):
        self.assertEqual(self.classify(INFO), ("unchanged", (5, 0, 1), []))

    def test_field_appended_in_the_padding_is_an_addition(self):
        self.assertEqual(self.classify(INFO + " signs:int=20"), ("added", (6, 0, 2), []))

    def test_field_appended_that_grows_the_struct_is_a_break(self):
        what, triple, lost = self.classify(
            INFO.replace("sizeof=24", "sizeof=32") + " signs:int=24")
        self.assertEqual((what, triple, lost), ("break", (6, 0, 0), [INFO]))

    def test_field_inserted_before_an_old_one_is_a_break(self):
        what, _, lost = self.classify(
            "type TA_Info sizeof=24 type:int=0 signs:int=4 name:const_char_*=8 flags:int=16")
        self.assertEqual((what, lost), ("break", [INFO]))

    def test_fields_reordered_is_a_break(self):
        what, _, lost = self.classify(
            "type TA_Info sizeof=24 name:const_char_*=0 type:int=8 flags:int=16")
        self.assertEqual((what, lost), ("break", [INFO]))

    def test_field_retyped_is_a_break(self):
        what, _, _ = self.classify(INFO.replace("flags:int", "flags:float"))
        self.assertEqual(what, "break")

    def test_field_removed_is_a_break(self):
        what, _, _ = self.classify(INFO.rsplit(" ", 1)[0])
        self.assertEqual(what, "break")

    def test_append_does_not_hide_another_removal(self):
        old = manifest(INFO, "function int TA_G(int)")
        what, _, lost = abi.compute_triple(old, manifest(INFO + " signs:int=20"))
        self.assertEqual((what, lost), ("break", ["function int TA_G(int)"]))

    def test_accepted_break_cycle_still_accepts_an_append(self):
        released = manifest(INFO, "function int TA_G(int)")
        committed = manifest(INFO).replace("version-info 5:0:1", "version-info 6:0:0")
        fresh = manifest(INFO + " signs:int=20")
        self.assertEqual(abi._needs_accept_break(released, committed, fresh), [])


if __name__ == "__main__":
    unittest.main()
