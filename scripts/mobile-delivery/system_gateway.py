"""Remote adapter for a system-owned Core using a separate, persistent Native unit.

Run on the named gateway over a pinned operator channel. Only systemd controls
startup. The original Core protocols own admission, authority and Run evidence.
"""
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import pwd
import re
import subprocess
import sys
import time


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def unit(name):
    require(re.fullmatch(r'[\w@.-]+\.service', name) and not name.startswith('-'), 'Invalid unit')
    keys = 'Id,ActiveState,MainPID,User,Restart,ControlGroup,ExecStart,FragmentPath'
    out = subprocess.check_output(['systemctl', 'show', name, '--property=' + keys], text=True)
    facts = dict(line.split('=', 1) for line in out.splitlines())
    require(facts['Id'] == name and facts['FragmentPath'].startswith('/etc/systemd/system/'), 'Wrong service')
    return facts


def process(service, user):
    facts = unit(service)
    pid = int(facts['MainPID'])
    proc = Path('/proc') / str(pid)
    require(facts['ActiveState'] == 'active' and pid > 1 and facts['User'] == user and
            proc.stat().st_uid == pwd.getpwnam(user).pw_uid and
            facts['ControlGroup'] == '/system.slice/' + service and
            any(line.endswith(':' + facts['ControlGroup']) for line in (proc/'cgroup').read_text().splitlines()),
            'Process identity unavailable')
    return proc, facts


class Gateway:
    def __init__(self, config, programs):
        self.config, self.programs = config, programs
        self.user, self.service = config['user'], config['service']
        self.state = Path(config['stateDirectory'])
        self.current = self.state / 'core-releases/current'
        self.runtime = Path(config['runtimeDirectory'])
        self.store = config['storePath']
        self.node = config['node']
        self.runtime_id = config['runtimeId']

    def run(self, args, data=None):
        output = subprocess.check_output(['runuser', '-u', self.user, '--', self.node, *args],
                                         input=json.dumps(data).encode(), cwd='/')
        return json.loads(output)

    def program(self, key, data):
        return self.run(['-e', self.programs[key]], data)

    def observe(self):
        core, service = process(self.service, self.user)
        native, _ = process(self.config['nativeService'], self.user)
        # The listening worker is launched from the resolved release. Do not
        # attribute the mutable current link to an already running process.
        children = (core/'task'/core.name/'children').read_text().split()
        workers = []
        for pid in children:
            try:
                args = (Path('/proc')/pid/'cmdline').read_bytes().decode().split('\0')
                if len(args) > 1 and args[1].endswith('/dist/control-endpoint-listener-worker.js'):
                    workers.append(Path(args[1]).parents[1])
            except FileNotFoundError:
                continue
        require(len(workers) == 1, 'Listener image unknown')
        image = workers[0]
        require(self.current.is_symlink() and image.parent == self.current.parent and
                re.fullmatch('[0-9a-f]{64}', image.name), 'Unverified release selection')
        cli = str(image/'dist/headless-runtime-cli.js')
        argv = (core/'cmdline').read_bytes().decode().rstrip('\0').split('\0')
        require(service['Restart'] == 'on-failure' and
                argv in ([self.node, cli, 'serve'], [self.node, str(self.current/'dist/headless-runtime-cli.js'), 'serve']) and
                (core/'exe').resolve() == Path(self.node), 'Original service startup changed')
        executable = (native/'exe').resolve(strict=True)
        folder = executable.parents[1]
        manifest = folder/'manifest.json'
        launch = dict(cli=cli, deploymentDigest=image.name, processId=int(core.name),
                      runtimeDirectory=str(self.runtime), storePath=self.store,
                      nativeProcessId=int(native.name), nativeStartTicks=(native/'stat').read_text().rsplit(')', 1)[1].split()[19],
                      nativeSha256=sha(executable), nativeArtifactDirectory=str(folder), nativeManifestSha256=sha(manifest))
        request = dict(launch=launch, runtimeId=self.runtime_id, socket=str(self.runtime/'control.sock'))
        evidence = self.program('READ_CORE_MAINTENANCE', request)
        mesh = self.run([str(image/'bin/amux'), '--endpoint', 'unix:' + request['socket'], 'mesh',
                         'inspect', '--domain', self.config['domain']])['result']
        directory = self.run([str(image/'bin/amux'), '--endpoint', 'unix:' + request['socket'],
                              'mesh', 'networks'])['result']
        require(directory.get('originalDomain') == self.config['domain'] and mesh['source'] == 'managed' and
                mesh['gateway']['state'] == 'listening' and mesh['gateway'].get('listener', {}).get('tls') is False,
                'Expected original gateway with upstream TLS')
        require(mesh['domain'] == self.config['domain'] and mesh['owner']['runtimeId'] == self.runtime_id and
                mesh['owner']['ownerInstanceId'] == evidence['owner']['ownerInstanceId'] and
                mesh.get('network') and mesh['apply']['state'] == 'active', 'Gateway unavailable')
        summary = dict(sourceCommit=json.loads((image/'release.json').read_text())['sourceCommit'],
                       peerId=mesh['network']['identity']['peerId'], selected=self.current.resolve().name, digest=image.name, sessions=len(evidence['bootstrap']['sessions']),
                       runs=len(evidence['nativeRuns']), nativeSha256=launch['nativeSha256'],
                       connected=sum(p['state']=='connected' for p in mesh['network']['peers']))
        listener = mesh['gateway']['listener']
        if not listener['tls']:
            # This adapter is for TLS termination on an upstream edge.
            conn = http.client.HTTPConnection(listener['host'], listener['port'], timeout=12)
            try:
                conn.request('GET', '/mobile-release.json')
                response = conn.getresponse()
                if response.status == 200:
                    value = json.loads(response.read(256 * 1024))
                    if response.getheader('X-AgentMux-Mobile-Build') == value['buildId']:
                        summary['web'] = value['buildId']
            except (OSError, ValueError, http.client.HTTPException):
                pass
            finally:
                conn.close()
        return request, evidence, summary


    def authority(self, digest):
        env = dict(HOME=pwd.getpwnam(self.user).pw_dir, AGENTMUX_STATE_DIRECTORY=str(self.state),
                   AGENTMUX_RUNTIME_DIRECTORY=str(self.runtime), AGENTMUX_AGENT_SESSION_STORE=self.store)
        return self.program('READ_UPGRADE_AUTHORITY', dict(stateDirectory=str(self.state), storePath=self.store,
                                                          env=env, digest=digest))

    def switch(self, digest, operation):
        result = self.program('SELECT_CORE_RELEASE', dict(stateDirectory=str(self.state),
                              operationId=operation, digest=digest))
        require(result['current'] == digest, 'Release selection unconfirmed')

    def activation(self, digest):
        unit_dir = Path('/run/systemd/system') / (self.service + '.d')
        file = unit_dir / ('90-mobile-' + digest + '.conf')
        cli = self.current.parent / digest / 'dist/headless-runtime-cli.js'
        require(all(re.fullmatch(r'/[a-zA-Z0-9_./-]+', name) for name in [self.node, str(cli)]),
                'Unsupported unit path')
        content = '[Service]\nExecStart=\nExecStart=' + self.node + ' ' + str(cli) + ' serve\n'
        return file, cli, content

    def override(self, digest, enable):
        file, cli, content = self.activation(digest)
        if enable:
            file.parent.mkdir(mode=0o755, exist_ok=True)
            with file.open('x') as stream:
                stream.write(content)
        elif file.is_file():
            require(file.read_text() == content, 'Unexpected activation override')
            file.unlink()
        else:
            require(str(self.current/'dist/headless-runtime-cli.js') in unit(self.service)['ExecStart'],
                    'Original restart path unavailable')
            return
        subprocess.check_call(['systemctl', 'daemon-reload'])
        target = cli if enable else self.current/'dist/headless-runtime-cli.js'
        require(str(target) in unit(self.service)['ExecStart'], 'Original restart path unconfirmed')

    def reconcile(self, marker, request, after, summary):
        saved = json.loads(marker.read_text())
        digest = saved['target']
        require(summary['digest'] == digest and summary['sourceCommit'] == saved['sourceCommit'] and
                saved['peerId'] == summary['peerId'] and
                self.authority(digest) == saved['authority'], 'New owner or authority unconfirmed')
        verify_continuity(saved['original'], after)
        for name in ('nativeProcessId', 'nativeStartTicks', 'nativeSha256'):
            require(request['launch'][name] == saved['launch'][name], 'Native process changed')
        require(self.current.resolve().name in (saved['previous'], digest), 'Another release was selected')
        self.switch(digest, 'mobile-' + digest)
        self.override(digest, False)
        marker.rename(marker.with_name(self.service + '-' + digest + '.verified'))
        return dict(summary, selected=digest, continuity='verified')

    def upgrade(self, candidate, apply):
        request, evidence, before = self.observe()
        marker = Path('/var/lib/agentmux-delivery') / (self.service + '.pending')
        if not candidate:
            return dict(before, pending=marker.exists())
        digest = candidate['digest']
        require(re.fullmatch('[0-9a-f]{64}', digest), 'Invalid release digest')
        if marker.exists():
            require(apply and before['digest'] == digest and json.loads(marker.read_text())['target'] == digest,
                    'Previous transition unconfirmed. Inspect the original service.')
            return self.reconcile(marker, request, evidence, before)
        require(before['digest'] == before['selected'] and
                str(self.current/'dist/headless-runtime-cli.js') in unit(self.service)['ExecStart'],
                'Unexpected restart path')
        if before['digest'] == digest:
            return before
        require(before['digest'] == self.config['expectedDigest'], 'Serving release changed')
        operation = 'mobile-' + digest
        stage = self.program('STAGE_CORE', dict(candidate, stateDirectory=str(self.state), node=self.node,
                                                operationId=operation))
        require(stage['digest'] == digest and
                json.loads((Path(stage['releaseDirectory'])/'release.json').read_text())['sourceCommit']
                == candidate['sourceCommit'], 'Wrong staged source')
        authority = self.authority(digest)
        require(authority['runtimeId'] == self.runtime_id, 'Original authority unavailable')
        self.run(['--input-type=module', '-e', '''
            import { readFileSync } from 'node:fs'
            import { pathToFileURL } from 'node:url'
            const { assertAgentMuxRuntimeCompatibility } = await import(pathToFileURL(process.argv[1]))
            assertAgentMuxRuntimeCompatibility(JSON.parse(readFileSync(0)))
            console.log('true')
        ''', str(Path(stage['releaseDirectory'])/'dist/ctxmux-run-adapter.js')], evidence['nativeRuntime'])
        override, _, _ = self.activation(digest)
        require(not override.is_symlink() and not override.exists() and not override.parent.is_symlink(),
                'Existing service override requires review')
        if not apply:
            return dict(before, staged=digest)
        # The operator explicitly pins the original installation. Never stop a
        # later owner or replay an interrupted transition on a second invocation.
        fresh, original, summary = self.observe()
        require(fresh == request and original['owner'] == evidence['owner'] and
                before['digest'] == summary['digest'] == summary['selected'] and summary['peerId'] == before['peerId'] and
                str(self.current/'dist/headless-runtime-cli.js') in unit(self.service)['ExecStart'] and
                self.authority(digest) == authority and not override.exists() and not override.is_symlink(),
                'Original owner changed during staging')
        marker.parent.mkdir(mode=0o700, exist_ok=True)
        with marker.open('x') as receipt:
            json.dump(dict(previous=before['digest'], target=digest, sourceCommit=candidate['sourceCommit'],
                           original=original, launch=request['launch'], peerId=before['peerId'], authority=authority), receipt)
            receipt.flush()
            os.fsync(receipt.fileno())
        stop = dict(ownerInstanceId=original['owner']['ownerInstanceId'], processId=original['owner']['processId'],
                    sourceDigest=before['digest'])
        ack = self.program('READ_CORE_MAINTENANCE', dict(request, shutdown=stop))
        require(ack.get('accepted') and ack['owner'] == original['owner'], 'Shutdown unconfirmed')
        for _ in range(60):
            if unit(self.service)['ActiveState'] == 'inactive':
                break
            time.sleep(.25)
        require(unit(self.service)['ActiveState'] == 'inactive' and
                not Path('/proc', str(stop['processId'])).exists(), 'Owner exit unconfirmed')
        try:
            require(self.current.resolve().name == before['digest'] and self.authority(digest) == authority,
                    'Authority or release changed before activation')
            self.override(digest, True)
            subprocess.check_call(['systemctl', 'start', self.service])
        except Exception:
            if unit(self.service)['ActiveState'] in ('inactive', 'failed') and self.current.resolve().name == before['digest']:
                self.override(digest, False)
                subprocess.check_call(['systemctl', 'start', self.service])
            raise
        for _ in range(100):
            if (self.runtime/'control.sock').is_socket() and unit(self.service)['ActiveState'] == 'active':
                break
            time.sleep(.2)
        # Mesh readiness can follow the control endpoint by a few seconds.
        for attempt in range(6):
            try:
                latest, after, summary = self.observe()
                break
            except (RuntimeError, subprocess.CalledProcessError, FileNotFoundError):
                if attempt == 5:
                    raise
                time.sleep(1)
        return self.reconcile(marker, latest, after, summary)


def verify_continuity(original, after):
    require(after['owner']['ownerInstanceId'] != original['owner']['ownerInstanceId'] and
            original['nativeRuntime'] == after['nativeRuntime'], 'Original Native identity unconfirmed')
    require(all(s in after['bootstrap']['sessions'] for s in original['bootstrap']['sessions']),
            'Original Session bindings changed')
    runs = {r['runId']: r for r in after['nativeRuns']}
    for old in original['nativeRuns']:
        new = runs.get(old['runId'])
        require(new and (new['pid'] == old['pid'] or new['state'] == 'exited' and new['pid'] is None) and
                new['outputBytes'] >= old['outputBytes'] and
                (old['inputBytes'] is None or (new['state'] == 'exited' if new['inputBytes'] is None
                                              else new['inputBytes'] >= old['inputBytes'])) and
                (new['state'] in ('running', 'exited') if old['state'] == 'running' else new['state'] != 'running'), 'Run continuity unconfirmed')


if __name__ == '__main__':
    os.umask(0o077)
    payload = json.load(sys.stdin)
    gateway = Gateway(payload['config'], payload['programs'])
    if not payload.get('candidate'):
        print(json.dumps(gateway.upgrade(None, False)))
        sys.exit()
    with open('/run/lock/agentmux-gateway-delivery.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        print(json.dumps(gateway.upgrade(payload.get('candidate'), payload.get('apply') is True)))
