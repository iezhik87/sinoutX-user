"""Community snapshots. Restore only to a new Compose project, never over an installation."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import tarfile
import tempfile

spec = importlib.util.spec_from_file_location("update", Path(__file__).with_name("update-personal.py"))
update = importlib.util.module_from_spec(spec)
spec.loader.exec_module(update)
msg = update.msg
ENV = update.ENV
ARCHIVES = {service + "-" + path.rsplit("/", 1)[1] + ".tar": [service, path]
            for service, paths in update.FILES.items() for path in paths}


def require(ok, reason):
    if not ok:
        raise SystemExit(reason)


def verify(folder):
    error = msg("Incomplete or invalid backup", "Неполная или повреждённая копия", "Няпоўная або пашкоджаная копія")
    manifest = folder / "manifest.json"
    require(manifest.is_file() and not manifest.is_symlink(), error)
    data = json.loads(manifest.read_text(encoding="utf-8"))
    require(isinstance(data, dict) and data.get("format", 1) == 1, error)
    sources, hashes = data.get("sources"), data.get("sha256")
    require(isinstance(sources, dict) and isinstance(hashes, dict), error)
    require({"minio-data.tar", "backend-uploads.tar"} <= sources.keys() <= ARCHIVES.keys(), error)
    require(set(hashes) == {".env", "database.dump", *sources}, error)
    office = {key for key in ARCHIVES if key.startswith("onlyoffice-")}
    require(not office.intersection(sources) or office <= sources.keys(), error)
    for name, expected in hashes.items():
        path = folder / name
        require(path.is_file() and not path.is_symlink() and update.digest(path) == expected, error + " — " + name)
        if name in sources:
            require(sources[name] == ARCHIVES[name], error)
            with tarfile.open(path, "r:") as tar:
                for item in tar:
                    require(update.safe_entry(item), error + " — " + name)
    with (folder / "database.dump").open("rb") as dump:
        require(dump.read(5) == b"PGDMP", error)
    require((folder / ".env").stat().st_size > 0, error)
    return data


def backup(check):
    require(ENV.is_file() and not ENV.is_symlink(), ".env")
    head = "archive"
    if Path(".git").exists():
        head = update.git("rev-parse", "HEAD")
        require(not Path(update.git("rev-parse", "--git-path", "sinout-update.json")).exists(), "bash update.sh")
    cfg = update.config(Path.cwd())
    containers = update.running_containers()
    profiles, _ = update.preflight(cfg, cfg, containers)
    for profile, service in [("office", "onlyoffice"), ("search", "search-service")]:
        require(profile not in profiles or service in containers, "docker compose ps " + service)
    if check:
        print(msg("Ready for backup", "Можно создать копию", "Можна стварыць копію"), cfg["name"])
        return
    folder = update.backup_folder(cfg, head)
    stopped = []
    try:
        update.stop_writers(containers, stopped)
        update.snapshot(folder, containers, cfg, head, head)
    finally:
        if stopped:
            update.docker("start", *reversed(stopped))
    verify(folder)
    host = cfg["services"]["nginx"]["ports"][0].get("host_ip")
    update.installer.health(host if host and host != "0.0.0.0" else "127.0.0.1")
    print(msg("Verified backup", "Копия проверена", "Копія праверана"), folder)


def portable_env(folder):
    # Do not reuse host paths or expose a new installation before its proxy is ready.
    text = (folder / ".env").read_text(encoding="utf-8")
    require(not re.search(r"(?m)^\s*(?:export\s+)?COMPOSE_", text), "COMPOSE_*")
    defaults = dict.fromkeys(["POSTGRES_DATA_DIR", "MINIO_DATA_DIR", "MEILI_DATA_DIR", "UPLOADS_DIR",
                              "BACKUP_MOUNT", "BACKUP_DIRS", "ONLYOFFICE_URL",
                              "ONLYOFFICE_INTERNAL_URL", "ONLYOFFICE_CALLBACK_BASE"], "")
    defaults["SINOUT_BIND"] = "127.0.0.1"
    for k, v in defaults.items():
        text = re.sub(r"(?m)^[ \t]*(?:export[ \t]+)?" + k + r"[ \t]*=.*$", "", text)
        text += "\n" + k + "=" + v
    return text + "\n"


def vacant(cfg):
    error = msg("Use a fresh folder and empty Compose project",
                "Нужна новая папка и пустой проект Compose", "Патрэбны новая папка і пусты праект Compose")
    require(not ENV.exists() and not ENV.is_symlink(), error)
    label = "label=com.docker.compose.project=" + cfg["name"]
    require(not update.docker("ps", "-aq", "--filter", label).strip(), error)
    require(not update.docker("volume", "ls", "-q", "--filter", label).strip(), error)
    names = {v["name"] for v in cfg["volumes"].values()}
    require(names.isdisjoint(update.docker("volume", "ls", "--format", "{{.Name}}").splitlines()), error)
    require(cfg["services"]["nginx"]["ports"][0].get("host_ip") == "127.0.0.1", error)
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 8090))
        probe.listen(1)
    require(not any(v.get("external") or v.get("driver_opts") for v in cfg["volumes"].values()), error)
    for service in ("postgres", "redis", "meilisearch", *update.FILES):
        for target, (kind, name) in update.mounts(cfg, service).items():
            if target != "/backups":
                require(kind == "volume" and name in names, error)


def import_files(folder, cfg, sources, temp):
    # Only the target data volume is mounted in each isolated extraction container.
    helper = temp / "volumes.json"
    for name, (service, target) in sources.items():
        volume = next(v["source"] for v in cfg["services"][service]["volumes"] if v["target"] == target)
        helper.write_text(json.dumps({
            "services": {"unpack": {
                "image": cfg["services"]["postgres"]["image"], "network_mode": "none",
                "entrypoint": ["sh", "-ec"], "read_only": True,
                "volumes": [{"type": "volume", "source": volume, "target": "/restore", "volume": {"nocopy": True}}],
            }},
            "volumes": {volume: {"name": cfg["volumes"][volume]["name"]}},
        }), encoding="utf-8")
        with (folder / name).open("rb") as stream:
            subprocess.run(["docker", "compose", "-p", cfg["name"], "-f", str(helper),
                            "run", "--rm", "-T", "--no-deps", "unpack",
                            'cd /restore && test -z "$(ls -A)" && tar -xpf -'], stdin=stream, check=True)


def restore(folder, apply):
    data = verify(folder)
    print(msg("Checksums OK", "Контрольные суммы совпадают", "Кантрольныя сумы супадаюць"), flush=True)
    if not apply:
        return
    require(not ENV.exists() and not ENV.is_symlink(), msg("Existing .env", "Уже есть .env", "Ужо ёсць .env"))
    with tempfile.TemporaryDirectory(dir=".", prefix=".restore-") as tmp:
        temp = Path(tmp)
        env = temp / ".env.local"
        env.write_text(portable_env(folder), encoding="utf-8")
        env.chmod(0o600)
        cfg = update.config(Path.cwd(), env)
        profiles, url = update.installer.validate(cfg)
        vacant(cfg)
        base = ["docker", "compose", "--env-file", str(env)]
        flags = [part for profile in profiles for part in ("--profile", profile)]
        subprocess.run([*base, *flags, "build"], check=True)
        vacant(cfg)
        import_files(folder, cfg, data["sources"], temp)
        subprocess.run([*base, "up", "-d", "--no-deps", "--wait", "--wait-timeout", "180", "postgres"], check=True)
        user = cfg["services"]["postgres"]["environment"]["POSTGRES_USER"]
        with (folder / "database.dump").open("rb") as stream:
            subprocess.run([*base, "exec", "-T", "postgres", "pg_restore", "-U", user, "-d", "sinout",
                            "--exit-on-error", "--single-transaction", "--no-owner", "--no-privileges"],
                           stdin=stream, check=True)
        os.link(env, ENV)
    update.activate(profiles, cfg, url)
    print(msg("Restored on localhost:8090. Check proxy and ONLYOFFICE settings.",
              "Восстановлено на localhost:8090. Проверьте прокси и ONLYOFFICE.",
              "Адноўлена на localhost:8090. Праверце проксі і ONLYOFFICE."))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["backup", "restore"])
    parser.add_argument("folder", nargs="?")
    parser.add_argument("--lang", choices=update.installer.LANGS, default=update.installer.lang)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--apply", action="store_true")
    modes.add_argument("--check", action="store_true")
    args = parser.parse_args()
    update.installer.lang = args.lang
    if args.action == "restore":
        require(args.folder, "bash restore.sh BACKUP [--apply]")
        restore(Path(os.getenv("SINOUT_CALLER", ".")) / args.folder, args.apply)
    else:
        require(not args.folder and not args.apply, "bash backup.sh [--check]")
        backup(args.check)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, tarfile.TarError, subprocess.CalledProcessError) as exc:
        sys.exit(msg("Operation stopped", "Операция остановлена", "Аперацыя спынена") + " — " + type(exc).__name__)
