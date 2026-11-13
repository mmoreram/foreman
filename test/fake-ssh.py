#!/usr/bin/env python3
"""A stand-in for ssh, for the tests: the «machine» is this computer, with its home in FAKE_SSH_HOME.

- The session (-tt -M -S sock … host command): runs the command in a pseudo-terminal, as sshd would,
  and keeps a file at the -S path while it lives (the master).
- A command on the master (-S sock -o ControlMaster=no … host command): runs it with sh -c, if the
  master is there.
- -G host: prints hostname and port, as ssh does.
- FAKE_SSH_PASSWORD: the machine asks for this password, through SSH_ASKPASS.
- FAKE_SSH_USER: the only user it lets in (user@host; without one, the local user).
- FAKE_SSH_KEYAUTH: keys count. A key given with -i gets in if its .pub is in
  FAKE_SSH_HOME/.ssh/authorized_keys (asking its passphrase through SSH_ASKPASS if it has one);
  otherwise it falls back to the password, unless PreferredAuthentications=publickey.
- FAKE_SSH_HOSTKEY: the machine's key line; without it in a UserKnownHostsFile, it won't connect.
"""
import os, pty, subprocess, sys

args = sys.argv[1:]
opts, sock, master, host, rest, identity = {}, None, False, None, [], None
i = 0
while i < len(args):
    a = args[i]
    if a == '-o':
        k, _, v = args[i + 1].partition('=')
        opts[k] = v
        i += 2
    elif a in ('-S', '-p', '-i'):
        if a == '-S':
            sock = args[i + 1]
        if a == '-i':
            identity = args[i + 1]
        i += 2
    elif a == '-M':
        master = True
        i += 1
    elif a in ('-tt', '-t', '-T', '-G'):
        opts[a] = True
        i += 1
    else:
        host = a
        rest = args[i + 1:]
        break
command = ' '.join(rest)
home = os.environ.get('FAKE_SSH_HOME', os.getcwd())

user = host.split('@')[0] if '@' in host else os.environ.get('USER', 'nadie')
if '-G' in opts:
    print(f'user {user}\nhostname {host.split("@")[-1]}\nport 22')
    sys.exit(0)

key = os.environ.get('FAKE_SSH_HOSTKEY')
if key:
    known = ''
    for f in opts.get('UserKnownHostsFile', '').split():
        try:
            known += open(f).read()
        except OSError:
            pass
    if key not in known:
        sys.stderr.write(f'No ED25519 host key is known for {host} and you have requested strict checking.\nHost key verification failed.\n')
        sys.exit(255)

env = dict(os.environ, HOME=home)
env.pop('FOREMAN_SSH_SECRET', None)

if not master and sock:
    # On the master connection: no password again, as with ControlMaster.
    if not os.path.exists(sock):
        sys.stderr.write('Control socket connect: No such file or directory\n')
        sys.exit(255)
    r = subprocess.run(['sh', '-c', command], cwd=home, env=env, input=sys.stdin.buffer.read())
    sys.exit(r.returncode)

def key_in():
    """The -i key, if keys count and the machine has it (and its passphrase, if any, is right)."""
    if not (os.environ.get('FAKE_SSH_KEYAUTH') and identity and opts.get('PubkeyAuthentication') != 'no'):
        return False
    try:
        pub = ' '.join(open(identity + '.pub').read().split()[:2])
        authorized = [' '.join(l.split()[:2]) for l in open(os.path.join(home, '.ssh', 'authorized_keys'))]
    except OSError:
        return False
    if pub not in authorized:
        return False
    if subprocess.run(['ssh-keygen', '-y', '-P', '', '-f', identity], capture_output=True).returncode == 0:
        return True
    askpass = os.environ.get('SSH_ASKPASS')
    if not askpass:
        return False
    r = subprocess.run([askpass, f"Enter passphrase for key '{identity}': "], capture_output=True, text=True)
    given = r.stdout.rstrip('\n') if r.returncode == 0 else ''
    return subprocess.run(['ssh-keygen', '-y', '-P', given, '-f', identity], capture_output=True).returncode == 0

keyed = key_in()
if os.environ.get('FAKE_SSH_KEYAUTH') and not keyed and opts.get('PreferredAuthentications') == 'publickey':
    sys.stderr.write(f'{host}: Permission denied (publickey).\n')
    sys.exit(255)

password = os.environ.get('FAKE_SSH_PASSWORD')
if password and not keyed:
    given = ''
    askpass = os.environ.get('SSH_ASKPASS')
    if askpass and os.environ.get('SSH_ASKPASS_REQUIRE') == 'force':
        r = subprocess.run([askpass, f'{host}\'s password: '], capture_output=True, text=True)
        given = r.stdout.rstrip('\n') if r.returncode == 0 else ''
    if given != password or os.environ.get('FAKE_SSH_USER', user) != user:
        sys.stderr.write(f'{host}: Permission denied (publickey,password).\n')
        sys.exit(255)

if sock:
    open(sock, 'w').close()
os.environ['HOME'] = home
os.environ.pop('FOREMAN_SSH_SECRET', None)
try:
    os.chdir(home)
    status = pty.spawn(['sh', '-c', command], lambda fd: os.read(fd, 65536))
finally:
    if sock and os.path.exists(sock):
        os.remove(sock)
sys.exit(os.waitstatus_to_exitcode(status) if status else 0)
