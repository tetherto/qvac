"""Fixture tests for chat_format_report.sdk_dialects.

Run: python3 -I -B .agents/skills/qv-fabric-1-validate/scripts/test_chat_format_report.py
"""
import importlib.util
import os
import subprocess
import unittest

_spec = importlib.util.spec_from_file_location(
    'chat_format_report', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'chat_format_report.py'))
report = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(report)

MATCH_TS, DIALECT_TS = report.DIALECT_TS

MAPPING = """
export function dialectForTag(tag: string) {
  if (/qwen/.test(tag)) return 'hermes'
  if (/llama-?3/.test(tag)) return 'llama3'
}
export const ARCHITECTURE_DIALECTS = new Map<string, Dialect>([
  ['qwen3', 'hermes'],
  ['llama', 'llama3'],
])
"""
REEXPORT = "export { dialectForTag, ARCHITECTURE_DIALECTS } from './dialect-match'\n"


def fake_git(files):
    """files maps a path to its contents; a missing path fails like `git show`."""
    def git(repo, *args):
        path = args[1].split(':', 1)[1]
        if path in files:
            return subprocess.CompletedProcess(args, 0, files[path], '')
        return subprocess.CompletedProcess(args, 128, '', "fatal: path '%s' does not exist" % path)
    return git


class SdkDialects(unittest.TestCase):
    def run_with(self, files):
        saved = report.git
        report.git = fake_git(files)
        try:
            return report.sdk_dialects('repo', 'rev')
        finally:
            report.git = saved

    def test_split_mapping(self):
        names, archs = self.run_with({MATCH_TS: MAPPING, DIALECT_TS: REEXPORT})
        self.assertEqual([d for _, d in names], ['hermes', 'llama3'])
        self.assertEqual(archs, {'qwen3': 'hermes', 'llama': 'llama3'})

    def test_older_inline_mapping(self):
        names, archs = self.run_with({DIALECT_TS: MAPPING})
        self.assertEqual(len(names), 2)
        self.assertEqual(archs['llama'], 'llama3')

    def test_malformed_mapping_names_the_script(self):
        with self.assertRaises(SystemExit) as e:
            self.run_with({MATCH_TS: 'export const x = 1\n', DIALECT_TS: REEXPORT})
        self.assertIn('could not parse', str(e.exception))

    def test_unreadable_revision_reports_git_error(self):
        with self.assertRaises(SystemExit) as e:
            self.run_with({})
        self.assertIn('cannot read', str(e.exception))
        self.assertIn('does not exist', str(e.exception))


if __name__ == '__main__':
    unittest.main()
