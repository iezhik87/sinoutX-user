"""Update the personal checkout only. Keep the last good snapshot outside the checkout."""
import argparse
from datetime import datetime, timezone
import hashlib
import importlib.util
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile

spec = importlib.util.spec_from_file_location("installer", Path(__file__).with_name("install-personal.py"))
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)
msg = installer.msg
docker = installer.docker
ENV = Path(".env")
# Stop all writers before the dump. Postgres stays up for pg_dump.
WRITERS = ("nginx", "onlyoffice", "mcp-server", "collab-server", "backend", "search-service", "minio")
FILES = {"backend": ["/app/uploads"], "minio": ["/data"], "search-service": ["/data"],
         "onlyoffice": ["/var/www/onlyoffice/Data", "/var/lib/onlyoffice", "/var/lib/postgresql"]}
CORE = ("postgres", "minio", "backend", "nginx")


def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()


def clean_head():
    if git("branch", "--show-current") != "main" or git("status", "--porcelain", "--untracked-files=no"):
        sys.exit(msg("Use a clean main branch", "Нужна чистая ветка main", "Патрэбная чыстая галіна main"))
    return git("rev-parse", "HEAD")


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def config(directory, env_file=".env"):
    compose = directory / "docker-compose.yml"
    overrides = set(re.findall(r"\$\{([A-Z][A-Z0-9_]*)", compose.read_text(encoding="utf-8")))
    conflicts = sorted((overrides | {"COMPOSE_FILE", "COMPOSE_PROFILES"}).intersection(os.environ))
    if conflicts or any(directory.glob("*compose.override.y*ml")):
        sys.exit(msg("Review Compose overrides", "Проверьте переопределения Compose",
                     "Праверце перавызначэнні Compose") + " " + ", ".join(conflicts))
    # Resolve the candidate's relative data mounts against the real installation.
    return json.loads(docker("compose", "--project-directory", str(Path.cwd()), "--env-file", str(env_file),
                             "-f", str(compose), "--profile", "*", "config", "--format", "json"))


def mounts(cfg, service):
    return {v["target"]: (v["type"], cfg["volumes"][v["source"]]["name"]
            if v["type"] == "volume" else v["source"])
            for v in cfg["services"][service].get("volumes", []) if not v.get("read_only")}


def live_mount(mount):
    kind = mount["Type"]
    source = mount.get("Name") or mount["Source"]
    # Windows Compose emits drive paths, Docker Desktop inspects Linux VM paths.
    if os.name == "nt" and kind == "bind":
        match = re.fullmatch(r"/run/desktop/mnt/host/([a-zA-Z])/(.*)", source)
        if match:
            source = match[1].upper() + ":\\" + match[2].replace("/", "\\")
    return kind, source


def preflight(old, new, containers):
    installer.validate(old)
    profiles, url = installer.validate(new)
    error = msg("Check project, running services and data mounts",
                "Проверьте проект, работающие сервисы и тома данных",
                "Праверце праект, запушчаныя сэрвісы і тамы даных")
    if old["name"] != new["name"] or any(not containers.get(s) for s in CORE):
        sys.exit(error)
    # A different .env may still parse successfully, but make stored secrets unreadable.
    live = dict(v.split("=", 1) for v in json.loads(docker(
        "inspect", "--format", "{{json .Config.Env}}", containers["backend"])) if "=" in v)
    for key in ("SINOUT_EDITION", "DEPLOYMENT_MODE", "DATABASE_URL", "ENCRYPTION_KEY",
                "MINIO_USER", "MINIO_PASSWORD", "JWT_SECRET"):
        if any(c["services"]["backend"]["environment"].get(key) != live.get(key) for c in (old, new)):
            sys.exit(error + " (" + key + ")")
    db = old["services"]["postgres"]
    if db["image"] != new["services"]["postgres"]["image"] or db["environment"] != new["services"]["postgres"]["environment"]:
        sys.exit(error + " (PostgreSQL)")
    for service in ("postgres", "redis", "meilisearch", *FILES):
        if service not in old["services"]:
            continue
        expected = mounts(old, service)
        if service not in new["services"] or mounts(new, service) != expected:
            sys.exit(error + " (" + service + ")")
        if service in containers:
            actual = json.loads(docker("inspect", "--format", "{{json .Mounts}}", containers[service]))
            active = {m["Destination"]: live_mount(m) for m in actual}
            if any(active.get(path) != source for path, source in expected.items()):
                sys.exit(error + " (" + service + ")")
    for service, profile in (("onlyoffice", "office"), ("search-service", "search"), ("browser-search", "browser-search")):
        if service in containers and profile not in profiles:
            profiles.append(profile)
    return profiles, url


def safe_entry(item):
    rel = PurePosixPath(item.name)
    # ONLYOFFICE Data directories use setgid for group inheritance.
    forbidden = 0o4000 if item.isdir() else 0o6000
    return (not rel.is_absolute() and ".." not in rel.parts and (item.isfile() or item.isdir())
            and not item.mode & forbidden and not item.sparse)


def stream(path, *args):
    with path.open("xb") as f:
        subprocess.run(["docker", *args], stdout=f, check=True)
    if path.suffix == ".tar":
        # Read every header, including the last member. Never extract into the checkout.
        with tarfile.open(path, "r:") as archive:
            for member in archive:
                if not safe_entry(member) or (member.isreg() and member.offset_data + member.size > path.stat().st_size):
                    raise ValueError(path.name)
    else:
        with path.open("rb") as f:
            subprocess.run(["docker", "exec", "-i", args[1], "pg_restore", "--list"],
                           stdin=f, stdout=subprocess.DEVNULL, check=True)


def snapshot(folder, containers, old, before, target):
    shutil.copyfile(ENV, folder / ".env")
    (folder / ".env").chmod(0o600)
    stream(folder / "database.dump", "exec", containers["postgres"], "pg_dump", "-Fc", "-U",
           old["services"]["postgres"]["environment"]["POSTGRES_USER"], "-d", "sinout")
    sources = {}
    for service, paths in FILES.items():
        if service not in containers:
            continue
        for path in paths:
            name = service + "-" + path.rsplit("/", 1)[1] + ".tar"
            stream(folder / name, "cp", containers[service] + ":" + path + "/.", "-")
            sources[name] = [service, path]
    manifest = {"format": 1, "from": before, "to": target, "project": old["name"], "sources": sources,
                "sha256": {p.name: digest(p) for p in folder.iterdir()}}
    temp = folder / "manifest.tmp"
    temp.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    temp.replace(folder / "manifest.json")


def storage_identity(cfg):
    return json.dumps([cfg["name"], {s: mounts(cfg, s) for s in ("postgres", "redis", "meilisearch", *FILES)
                                    if s in cfg["services"]}], sort_keys=True)


def activate(profiles, cfg, url):
    flags = [item for profile in profiles for item in ("--profile", profile)]
    base = ("compose", "--env-file", ".env", *flags)
    docker(*base, "up", "-d", "--no-build", "--wait", "--wait-timeout", "600", live=True)
    # Bind-mounted nginx.conf may have a new inode even when Compose YAML is unchanged.
    docker(*base, "up", "-d", "--no-deps", "--force-recreate", "--wait", "nginx", live=True)
    host = cfg["services"]["nginx"]["ports"][0].get("host_ip")
    installer.health(host if host and host != "0.0.0.0" else "127.0.0.1")
    print(msg("Updated", "Обновлено", "Абноўлена"), url)


def running_containers():
    containers = {}
    for line in docker("compose", "--env-file", ".env", "--profile", "*", "ps", "--status", "running",
                       "--format", "{{.Service}} {{.ID}}").splitlines():
        service, cid = line.split()
        if service in containers:
            sys.exit(service)
        containers[service] = cid
    return containers


def backup_folder(old, before):
    root = Path.cwd().parent / (".sinoutx-backups-" + old["name"])
    if root.is_symlink():
        sys.exit(str(root))
    root.mkdir(mode=0o700, exist_ok=True)
    folder = root / (datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ") + "-" + before[:10])
    folder.mkdir(mode=0o700)
    print(msg("Backup", "Резервная копия", "Рэзервовая копія"), folder, flush=True)
    return folder


def stop_writers(containers, stopped):
    for name in WRITERS:
        if name in containers:
            stopped.append(containers[name])
            docker("stop", "-t", "45", containers[name])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--lang", choices=installer.LANGS, default=installer.lang)
    args = parser.parse_args()
    installer.lang = args.lang
    if not ENV.is_file() or ENV.is_symlink():
        sys.exit(msg("Restore the original .env", "Восстановите исходный .env", "Аднавіце зыходны .env"))
    before = clean_head()
    state = Path(git("rev-parse", "--git-path", "sinout-update.json"))
    if state.exists():
        pending = json.loads(state.read_text(encoding="utf-8"))
        current = config(Path.cwd())
        if (pending["to"] != before or pending["env"] != digest(ENV)
                or pending["storage"] != storage_identity(current)):
            sys.exit(msg("Check interrupted update", "Проверьте прерванное обновление", "Праверце перарванае абнаўленне"))
        print(msg("Resuming", "Продолжение", "Працяг"), pending["backup"])
        profiles, url = installer.validate(current)
        if not args.check:
            activate(sorted(set(profiles + pending["profiles"])), current, url)
            state.unlink()
        return

    git("fetch", "origin", "main")
    target = git("rev-parse", "FETCH_HEAD")
    git("merge-base", "--is-ancestor", before, target)
    old = config(Path.cwd())
    installer.validate(old)
    env_hash = digest(ENV)
    containers = running_containers()
    if before == target:
        preflight(old, old, containers)
        print(msg("Already current", "Установлена последняя версия", "Усталявана апошняя версія"), before[:10])
        return
    print(before[:10], "->", target[:10], flush=True)
    with tempfile.TemporaryDirectory() as tmp:
        candidate = Path(tmp) / "candidate"
        git("worktree", "add", "--detach", "--quiet", str(candidate), target)
        try:
            new = config(candidate)
            profiles, url = preflight(old, new, containers)
            if args.check:
                print(msg("Checks passed", "Проверки пройдены", "Праверкі пройдзены"), *profiles)
                return
            flags = [item for profile in profiles for item in ("--profile", profile)]
            docker("compose", "-p", old["name"], "--project-directory", str(candidate),
                   "--env-file", str(ENV.resolve()), "-f", str(candidate / "docker-compose.yml"),
                   *flags, "build", live=True)
        finally:
            git("worktree", "remove", str(candidate))

    if clean_head() != before or digest(ENV) != env_hash:
        sys.exit(msg("Configuration changed", "Конфигурация изменилась", "Канфігурацыя змянілася"))
    folder = backup_folder(old, before)
    stopped = []
    switched = False
    try:
        stop_writers(containers, stopped)
        snapshot(folder, containers, old, before, target)
        if digest(ENV) != env_hash or digest(folder / ".env") != env_hash or clean_head() != before:
            sys.exit(msg("Configuration changed", "Конфигурация изменилась", "Канфігурацыя змянілася"))
        pending = {"to": target, "backup": str(folder), "profiles": profiles,
                   "env": env_hash, "storage": storage_identity(new)}
        marker = state.with_suffix(".tmp")
        marker.write_text(json.dumps(pending), encoding="utf-8")
        marker.replace(state)
        git("merge", "--ff-only", "--no-overwrite-ignore", target)
        switched = True
        if digest(ENV) != env_hash or storage_identity(config(Path.cwd())) != pending["storage"]:
            sys.exit(msg("Configuration changed", "Конфигурация изменилась", "Канфігурацыя змянілася"))
        activate(profiles, new, url)
        state.unlink()
    finally:
        if not switched and stopped:
            if git("rev-parse", "HEAD") == before:
                state.unlink(missing_ok=True)
            docker("start", *reversed(stopped))
        elif state.exists():
            print(msg("Fix the error and rerun bash update.sh. Keep the backup.",
                      "Исправьте ошибку и повторите bash update.sh. Сохраните копию.",
                      "Выпраўце памылку і паўтарыце bash update.sh. Захавайце копію."), file=sys.stderr)


if __name__ == "__main__":
    try:
        main()
    except (OSError, subprocess.CalledProcessError, ValueError, tarfile.TarError) as exc:
        sys.exit(msg("Update stopped", "Обновление остановлено", "Абнаўленне спынена") + " — " + type(exc).__name__)
