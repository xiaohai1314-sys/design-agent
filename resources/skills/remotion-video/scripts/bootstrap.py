"""Remotion lazy bootstrap. Python standard library only; no global installs."""
import argparse, hashlib, json, os, re, shutil, subprocess, sys, tempfile, urllib.request, zipfile
from pathlib import Path
from datetime import datetime
VERSION = '4.0.539'
COMMIT = '30d4553ecd46fbc5212fd0ff006ae43af522158b'
ARCHIVE_SHA = '9415e530efccaa73265842f589e97216e49e2de5ec156521ede6e5101bf36d69'
URL = 'https://codeload.github.com/remotion-dev/skills/zip/' + COMMIT
SKILL = Path(__file__).resolve().parents[1]

def docs(cache):
    bundled = SKILL / 'official/skills/remotion-best-practices/SKILL.md'
    if bundled.is_file():
        print('OFFICIAL_ENTRY', bundled); return
    cache.mkdir(parents=True, exist_ok=True)
    archive = cache / ('official-skills-' + COMMIT + '.zip')
    target = cache / ('official-skills-' + COMMIT)
    entry = target / ('skills-' + COMMIT) / 'skills/remotion-best-practices/SKILL.md'
    if entry.is_file() and (target / '.verified').is_file():
        print('OFFICIAL_ENTRY', entry); return
    if not archive.exists() or hashlib.sha256(archive.read_bytes()).hexdigest() != ARCHIVE_SHA:
        part = archive.with_suffix('.download')
        print('Downloading official references (~1 MB):', archive, flush=True)
        request = urllib.request.Request(URL, headers={'User-Agent': 'Remotion-local-bootstrap'})
        with urllib.request.urlopen(request, timeout=60) as response, part.open('wb') as out:
            shutil.copyfileobj(response, out)
        if hashlib.sha256(part.read_bytes()).hexdigest() != ARCHIVE_SHA:
            raise RuntimeError('Official archive checksum mismatch; downloaded file retained for inspection.')
        part.replace(archive)
    if target.exists():
        raise RuntimeError('Incomplete reference directory exists; preserve it and choose a new cache directory: ' + str(target))
    with zipfile.ZipFile(archive) as z:
        for name in z.namelist():
            resolved = (target / name).resolve()
            if not resolved.is_relative_to(target.resolve()):
                raise RuntimeError('Unsafe archive path')
        z.extractall(target)
    if not entry.is_file(): raise RuntimeError('Official entry missing')
    (target / '.verified').write_text(ARCHIVE_SHA, encoding='utf-8')
    print('OFFICIAL_ENTRY', entry)

def scaffold(project):
    marker = project / '.remotion-lazy-project.json'
    if marker.exists() and (project / 'package.json').is_file(): return
    if project.exists() and any(project.iterdir()):
        raise RuntimeError('Refusing to overwrite a non-empty project: ' + str(project))
    project.mkdir(parents=True, exist_ok=True)
    files = {
        'package.json': json.dumps({'name':'remotion-local-video','private':True,'version':'1.0.0',
            'scripts':{'dev':'remotion studio','check':'tsc --noEmit'},
            'dependencies':{'remotion':VERSION,'@remotion/cli':VERSION,'react':'19.2.3','react-dom':'19.2.3'},
            'devDependencies':{'typescript':'5.9.3','@types/react':'19.2.7'},
            'engines':{'node':'^20.19.0 || ^22.13.0 || >=24'}},indent=2),
        'tsconfig.json': json.dumps({'compilerOptions':{'target':'ES2020','lib':['ES2020','DOM'],'jsx':'react-jsx','module':'ESNext','moduleResolution':'node','esModuleInterop':True,'skipLibCheck':True,'strict':True,'noEmit':True},'include':['src']},indent=2),
        'src/index.tsx': "import {registerRoot} from 'remotion';\nimport {Root} from './Root';\nregisterRoot(Root);\n",
        'src/Root.tsx': "import React from 'react';\nimport {AbsoluteFill,Composition,interpolate,useCurrentFrame} from 'remotion';\nconst Starter: React.FC = () => {const frame=useCurrentFrame();return <AbsoluteFill style={{backgroundColor:'#102030',color:'white',alignItems:'center',justifyContent:'center',fontFamily:'sans-serif',fontSize:80,opacity:interpolate(frame,[0,20],[0,1],{extrapolateRight:'clamp'})}}>Remotion Ready</AbsoluteFill>;};\nexport const Root: React.FC = () => <Composition id=\"Starter\" component={Starter} durationInFrames={90} fps={30} width={1920} height={1080}/>;\n",
        '.gitignore':'node_modules/\nout/\n.remotion/\n',
        '.remotion-lazy-project.json':json.dumps({'version':VERSION})}
    for name, content in files.items():
        path=project/name;path.parent.mkdir(parents=True,exist_ok=True);path.write_text(content,encoding='utf-8')
    print('SCAFFOLDED', project, flush=True)

def runtime(node, need_npm=False):
    node=node.resolve()
    if not node.is_file(): raise RuntimeError('Node.js executable not found: '+str(node))
    npm_cmd=[]
    if need_npm:
        if os.name=='nt':
            npm=node.parent/'node_modules/npm/bin/npm-cli.js'
            if not npm.is_file(): raise RuntimeError('Bundled npm missing: '+str(npm))
            npm_cmd=[str(node),str(npm)]
        else:
            npm=shutil.which('npm',path=str(node.parent)+os.pathsep+os.environ.get('PATH',''))
            if not npm: raise RuntimeError('npm executable not found in PATH')
            npm_cmd=[npm]
    ver=subprocess.check_output([str(node),'--version'],text=True).strip().lstrip('v')
    nums=tuple(int(n) for n in ver.split('.')[:3])
    if not ((nums[0]==20 and nums>=(20,19,0)) or (nums[0]==22 and nums>=(22,13,0)) or nums[0]>=24):
        raise RuntimeError('Unsupported Node.js '+ver)
    env=os.environ.copy();env['PATH']=str(node.parent)+os.pathsep+env.get('PATH','')
    return node,npm_cmd,env

def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('action',choices=['docs','scaffold','prepare','check','preview','render-check','render'])
    ap.add_argument('--node',type=Path);ap.add_argument('--project',type=Path);ap.add_argument('--cache',type=Path)
    ap.add_argument('--browser',type=Path);ap.add_argument('--composition',default='Starter')
    ap.add_argument('--output',default='');ap.add_argument('--background',action='store_true')
    a=ap.parse_args()
    if a.action=='docs':
        if not a.cache: ap.error('--cache is required')
        docs(a.cache.resolve());return
    if not a.project: ap.error('--project is required')
    project=a.project.resolve()
    if a.action=='scaffold': scaffold(project);return
    if not a.node: ap.error('--node is required')
    node,npm_cmd,env=runtime(a.node,need_npm=(a.action=='prepare'))
    if a.action=='prepare':
        if not project.exists(): project.parent.mkdir(parents=True,exist_ok=True)
        if shutil.disk_usage(project if project.exists() else project.parent).free < 2*1024**3:
            raise RuntimeError('Reserve at least 2 GB free disk space before installing.')
        scaffold(project)
        cmd=npm_cmd+['ci' if (project/'package-lock.json').exists() else 'install','--no-fund','--no-audit']
    elif a.action=='check':
        cmd=[str(node),str(project/'node_modules/typescript/bin/tsc'),'--noEmit']
    else:
        cli=project/'node_modules/@remotion/cli/remotion-cli.js'
        if not cli.is_file(): raise RuntimeError('Remotion dependencies missing; initialize the project first.')
        cmd=[str(node),str(cli)]
        if a.action=='preview':
            cmd+=['studio']
            if a.background:
                log_dir=project/'out';log_dir.mkdir(parents=True,exist_ok=True)
                log_file=log_dir/'studio.log'
                popen_kwargs={'cwd':project,'env':env,'stdout':log_file.open('ab'),'stderr':subprocess.STDOUT,'stdin':subprocess.DEVNULL}
                if os.name=='nt':
                    popen_kwargs['creationflags']=subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW
                else:
                    popen_kwargs['start_new_session']=True
                with popen_kwargs['stdout'] as log_handle:
                    popen_kwargs['stdout']=log_handle
                    proc=subprocess.Popen(cmd,**popen_kwargs)
                print('PREVIEW_PID',proc.pid,flush=True)
                print('PREVIEW_LOG',log_file,flush=True)
                return
        elif a.action in ('render', 'render-check'):
            if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_\-]*', a.composition):
                raise RuntimeError('Composition id contains unsafe characters')
            output=a.output.strip() or ('out/'+a.composition+'-'+datetime.now().strftime('%Y%m%d-%H%M%S')+'.mp4')
            out_path=(project/output).resolve()
            if not out_path.is_relative_to(project.resolve()):
                raise RuntimeError('Render output must stay inside the project directory')
            cmd+=['render',a.composition,str(out_path)]
            if a.action=='render-check': cmd+=['--frames=0-29','--scale=0.5','--concurrency=2']
            if a.browser:
                if not a.browser.is_file():raise RuntimeError('Browser executable does not exist')
                cmd+=['--browser-executable='+str(a.browser.resolve())]
            print('OUTPUT',out_path,flush=True)
        print('RUN',subprocess.list2cmdline(cmd),flush=True)
    result=subprocess.run(cmd,cwd=project,env=env)
    if result.returncode: raise RuntimeError('Command failed with exit code '+str(result.returncode))

if __name__=='__main__':
    try: main()
    except Exception as error:
        print('ERROR:',error,file=sys.stderr);sys.exit(1)
