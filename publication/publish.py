"""Publish from a network-enabled checkout using Git and authenticated GitHub CLI."""
from pathlib import Path
from tempfile import TemporaryDirectory
from hashlib import sha256
import subprocess as sp
import re, json

root = Path(__file__).resolve().parent
repo = "aakrit2005/DocFocus-Offline-AI-Document-Intelligence-System"
url = "https://github.com/" + repo
tag = "v0.1.0"
source = "3a3a2c44d448b92e13bd539b1e5e9fd592e35438"
exe = root.parent.parent / "DocFocus_setup.exe"
expected = "1517b542f1462e472869f85ada92ffb35615727d0a4c2493d909047b324a3140"

def check(ok, message):
    if not ok:
        raise SystemExit(message)

def git(d, *args):
    return sp.check_output(["git", "-c", "core.autocrlf=false", "-c",
        "user.email=aakrit2005@users.noreply.github.com", *args], cwd=d).decode().strip()

def gh(*args):
    return sp.check_output(["gh", *args, "--repo", repo]).decode().strip()

def verify(d):
    sums = d / "docs/SHA256SUMS.txt"
    matches = re.findall(r"(?im)^\s*([0-9a-f]{64})[ \t]+\*?(?:\./)?DocFocus_setup\.exe\s*$",
                         sums.read_text(encoding="utf-8-sig"))
    check(len(matches)==1 and matches[0].lower()==expected==sha256(exe.read_bytes()).hexdigest(),
          f"Stop. Repository checksum missing, ambiguous or different. Found {matches}, expected {expected}")
    return sums

def prepare(d):
    verify(d)
    readme = d / "README.md"
    body = readme.read_bytes().decode("utf-8")
    link = url + "/releases/tag/" + tag
    if link not in body:
        heads = list(re.finditer(r"(?im)^#{1,6}[ \t]+[^\r\n]*(?:windows.*(?:install|setup)|installer.*windows|windows binary)[^\r\n]*",body))
        check(len(heads)==1, "Could not identify one Windows installer heading. Review README.md.")
        pos = heads[0].end()
        nl = "\r\n" if "\r\n" in body else "\n"
        snippet = (root/"Windows.md").read_text(encoding="utf-8-sig").strip().replace("\n",nl)
        readme.write_bytes((body[:pos]+nl*2+snippet+nl+body[pos:]).encode())
        git(d,"add","README.md")
    git(d,"fetch",str(root/"source"),"main")
    check(git(d,"rev-parse","FETCH_HEAD")==source,"Local source changed")
    paths = git(d,"ls-tree","-r","--name-only",source).splitlines()
    existing = set(git(d,"ls-files").splitlines())
    for path in paths:
        if path not in existing:
            git(d,"restore","--source="+source,"--staged","--worktree","--",path)
        elif git(d,"rev-parse",":"+path)!=git(d,"rev-parse",source+":"+path):
            check(path==".gitignore", "Conflicting remote file "+path)
            ignore = d / path
            extra = (root/"source"/path).read_bytes()
            if extra not in ignore.read_bytes():
                ignore.write_bytes(ignore.read_bytes()+b"\n"+extra)
                git(d,"add",path)
    if git(d,"diff","--cached","--name-only"):
        git(d,"commit","-m","Publish DocFocus source and recommend the Windows installer")
    verify(d)
    check(link in readme.read_text(encoding="utf-8"),"Missing release link")
    return git(d,"rev-parse","HEAD")

def publish():
    with TemporaryDirectory() as tmp:
        d = Path(tmp)/"main"
        git(tmp,"clone","--branch","main","--single-branch",url+".git",str(d))
        verify(d)
        check(not git(d,"ls-remote","origin","refs/tags/"+tag),"Tag already exists. Inspect before continuing.")
        check(not any(x["tagName"]==tag for x in json.loads(gh("release","list","--json","tagName"))),"Release already exists")
        commit = prepare(d)
        git(d,"push","origin","HEAD:refs/heads/main")
        check(git(d,"ls-remote","origin","refs/heads/main").split()[0]==commit,"Remote main changed")
        sums = verify(d)
        print(commit, gh("release","create",tag,str(exe),str(sums),"--target",commit,
            "--title","DocFocus v0.1.0 — Initial Release","--prerelease","--notes-file",str(root/"RELEASE.md")))
        info = json.loads(gh("release","view",tag,"--json","url,isDraft,isPrerelease,assets"))
        check(info["isPrerelease"] and not info["isDraft"] and info["url"]==url+"/releases/tag/"+tag,"Check release status")
        git(d,"fetch","origin","refs/tags/"+tag)
        check(git(d,"rev-parse","FETCH_HEAD^{commit}")==commit,"Wrong tag target")
        gh("release","download",tag,"--dir",tmp)
        for asset in (exe,sums):
            check((Path(tmp)/asset.name).read_bytes()==asset.read_bytes(),"Download differs: "+asset.name)
        print(info["url"],expected)
        for asset in info["assets"]:
            print(asset["url"])

if __name__=="__main__":
    publish()
