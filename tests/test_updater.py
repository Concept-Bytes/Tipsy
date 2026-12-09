import subprocess

import pytest

from tipsy import updater


def git(cwd, *args):
    subprocess.run(['git', '-C', str(cwd), '-c', 'user.name=t', '-c', 'user.email=t@t', *args],
                   check=True, capture_output=True)


@pytest.fixture
def repos(tmp_path, monkeypatch):
    origin, pi = tmp_path / 'origin', tmp_path / 'pi'
    origin.mkdir()
    git(origin, 'init', '-q', '-b', 'main')
    (origin / 'requirements.txt').write_text('')
    (origin / 'a.txt').write_text('one')
    git(origin, 'add', '-A')
    git(origin, 'commit', '-q', '-m', 'first')
    subprocess.run(['git', 'clone', '-q', str(origin), str(pi)], check=True)
    monkeypatch.setattr(updater, 'ROOT', pi)
    monkeypatch.setattr(updater, '_state', {**updater._state, 'current': '', 'available': False, 'supported': True})
    return origin, pi


def publish(origin, text='two', message='Add faster pours'):
    (origin / 'a.txt').write_text(text)
    git(origin, 'commit', '-qam', message)


def test_up_to_date_then_finds_and_installs_an_update(repos):
    origin, pi = repos
    assert updater.check()['available'] is False
    publish(origin)
    state = updater.check()
    assert state['available'] and state['behind'] == 1 and state['notes'] == ['Add faster pours']
    assert (pi / 'a.txt').read_text() == 'one'            # checking changes nothing
    after = updater.install(packages=False)
    assert (pi / 'a.txt').read_text() == 'two'
    assert after['available'] is False and after['current'] != state['current']


def test_hand_edited_files_are_not_overwritten(repos):
    origin, pi = repos
    (pi / 'a.txt').write_text('edited on the pi')
    publish(origin)
    with pytest.raises(updater.UpdateError, match='changed by hand'):
        updater.install(packages=False)
    assert (pi / 'a.txt').read_text() == 'edited on the pi'


def test_folder_without_git_reports_unsupported(tmp_path, monkeypatch):
    monkeypatch.setattr(updater, 'ROOT', tmp_path)
    monkeypatch.setattr(updater, '_state', {**updater._state, 'current': '', 'supported': True})
    assert updater.check()['supported'] is False
    assert updater.status()['supported'] is False
