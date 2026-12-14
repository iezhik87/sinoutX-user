"""Exercise opt-in/rollback with a fake docker executable; never touch real .env."""
from pathlib import Path
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import unittest

REPO = Path(__file__).resolve().parents[1]
git = shutil.which('git')
BASH = shutil.which('bash')
if not BASH and git:
    candidate = Path(git).resolve().parent.parent / 'bin/bash.exe'
    if candidate.is_file(): BASH = str(candidate)


@unittest.skipUnless(BASH, 'Bash is needed to validate the deployment helper')
class SearchConfiguration(unittest.TestCase):
    def setUp(self):
        tools = REPO / '.tools'
        tools.mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(prefix='search-config-', dir=tools)
        self.root = Path(self.temp.name).resolve()
        assert self.root.is_relative_to(tools.resolve())
        self.addCleanup(self.temp.cleanup)
        (self.root / 'scripts').mkdir()
        self.script = self.root / 'scripts/enable-search-service.sh'
        self.script.write_text((REPO / 'scripts/enable-search-service.sh').read_text(encoding='utf-8'), encoding='utf-8', newline='\n')
        self.bin = self.root / 'bin'
        self.bin.mkdir()
        for name, source in {
            'docker': '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$DOCKER_TEST_LOG"\nexit 0\n',
            'python3': '#!/usr/bin/env bash\nexec ' + shlex.quote(Path(sys.executable).as_posix()) + ' "$@"\n',
        }.items():
            file = self.bin / name
            file.write_text(source, encoding='utf-8', newline='\n')
            file.chmod(0o755)
        self.log = self.root / 'docker.log'
        self.env = {**os.environ, 'PATH': str(self.bin) + os.pathsep + os.environ.get('PATH', ''), 'DOCKER_TEST_LOG': self.log.as_posix()}

    def run_helper(self, mode='on'):
        result = subprocess.run([BASH, self.script.as_posix(), mode], env=self.env, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result.stdout

    def test_enable_idempotence_and_fast_rollback(self):
        file = self.root / '.env'
        file.write_text('SEARCH_API=serper\nSEARCH_API_KEY="existing-provider-key"\nBROWSER_SEARCH_MODE=fallback\n', encoding='utf-8')
        output = self.run_helper()
        enabled = file.read_text(encoding='utf-8')
        token = re.search(r'^SEARCH_SERVICE_TOKEN=([a-f0-9]{64})$', enabled, re.M).group(1)
        self.assertNotIn(token, output)
        self.assertIn('SEARCH_SERVICE_ENABLED=true', enabled)
        self.assertIn('SEARCH_API_KEY="existing-provider-key"', enabled)
        self.assertIn('BROWSER_SEARCH_MODE=fallback', enabled)
        self.run_helper()
        self.assertEqual(file.read_text(encoding='utf-8'), enabled)
        before = self.log.read_text(encoding='utf-8')
        self.run_helper('off')
        disabled = file.read_text(encoding='utf-8')
        self.assertIn('SEARCH_SERVICE_ENABLED=false', disabled)
        self.assertIn(token, disabled)
        new_calls = self.log.read_text(encoding='utf-8')[len(before):]
        self.assertNotIn('build', new_calls)
        self.assertIn('--force-recreate backend', new_calls)

    def test_existing_quoted_token_is_preserved_and_invalid_token_rejected(self):
        file = self.root / '.env'
        line = 'SEARCH_SERVICE_TOKEN="' + 'a' * 64 + '" # existing credential\n'
        file.write_text(line, encoding='utf-8')
        self.run_helper()
        self.assertIn(line, file.read_text(encoding='utf-8'))
        file.write_text('SEARCH_SERVICE_TOKEN=changeme\n', encoding='utf-8')
        result = subprocess.run([BASH, self.script.as_posix(), 'on'], env=self.env, capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(file.read_text(encoding='utf-8'), 'SEARCH_SERVICE_TOKEN=changeme\n')

    def test_shell_syntax_for_all_touched_helpers(self):
        for relative in ['deploy.sh', 'scripts/enable-search-service.sh', 'scripts/search-doctor.sh', 'scripts/compare-search.sh']:
            file = self.root / Path(relative).name
            file.write_text((REPO / relative).read_text(encoding='utf-8'), encoding='utf-8', newline='\n')
            result = subprocess.run([BASH, '-n', file.as_posix()], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, relative + ': ' + result.stderr)


if __name__ == '__main__': unittest.main()
