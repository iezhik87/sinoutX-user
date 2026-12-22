"""First installation and safe retries for the personal edition. Standard library only."""
import argparse
import json
import os
from pathlib import Path
import re
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request

LANGS = ("en", "ru", "be")
lang = os.getenv("LANG", "en")[:2]
lang = lang if lang in LANGS else "en"


def msg(en, ru, be):
    return (en, ru, be)[LANGS.index(lang)]


def stop(reason):
    raise SystemExit(reason)


def origin(url):
    url = url.rstrip("/")
    if not re.fullmatch(r"https?://[a-zA-Z0-9.-]+(?::[0-9]{1,5})?", url):
        return None
    parts = urllib.parse.urlsplit(url)
    host = parts.hostname
    if parts.scheme == "http" and host not in ("localhost", "127.0.0.1"):
        return None
    if any(not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
           for label in host.split(".")):
        return None
    try:
        return url if parts.port != 0 else None
    except ValueError:
        return None


def fresh_config(template, args):
    interactive = sys.stdin.isatty() and not args.yes and not args.check
    url = args.url
    if not url and interactive:
        url = input(msg("App URL", "Адрес приложения", "Адрас праграмы") + " [http://localhost:8090] ").strip()
    url = origin(url or "http://localhost:8090")
    if not url:
        stop(msg("Use an HTTPS origin or local HTTP", "Укажите HTTPS-адрес или локальный HTTP",
                 "Укажыце HTTPS-адрас або лакальны HTTP"))

    def choose(flag, question):
        return flag or (interactive and input(question + " [y/N] ").strip().lower() in ("y", "yes", "д", "да", "так", "т"))

    search = choose(args.search, msg("Enable Search with persistent query history?",
        "Включить Search с сохранением истории запросов?", "Уключыць Search з захаваннем гісторыі запытаў?"))
    browser = choose(args.browser_search, msg("Enable Chromium fallback (1 GB RAM)?",
        "Включить резервный поиск Chromium (1 ГБ ОЗУ)?", "Уключыць запасны пошук Chromium (1 ГБ памяці)?"))
    keys = ("DB_PASSWORD", "REDIS_PASSWORD", "MEILI_KEY", "MINIO_PASSWORD", "JWT_SECRET",
            "ENCRYPTION_KEY", "MCP_API_KEY", "SEARXNG_SECRET")
    values = {key: secrets.token_hex(32) for key in keys}
    values.update(APP_URL=url, CORS_ORIGIN=url, DEPLOYMENT_MODE="self-hosted", SINOUT_EDITION="solo",
                  SINOUT_BIND="127.0.0.1", SMTP_HOST="", SMTP_USER="", SMTP_PASS="", SMTP_FROM="",
                  SEARCH_SERVICE_ENABLED="true" if search else "false",
                  SEARCH_SERVICE_TOKEN=secrets.token_hex(32) if search else "",
                  BROWSER_SEARCH_MODE="fallback" if browser else "off",
                  BROWSER_SEARCH_TOKEN=secrets.token_hex(32) if browser else "")
    for key, value in values.items():
        line = key + "=" + value
        template, n = re.subn("^" + key + "=.*$", lambda _: line, template, flags=re.M)
        if not n:
            template += "\n" + line
    return template.rstrip() + "\n"


def docker(*args, live=False):
    try:
        result = subprocess.run(["docker", *args], check=True, text=True,
                                capture_output=not live, timeout=None if live else 60)
        return result.stdout
    except (OSError, subprocess.SubprocessError):
        # Compose diagnostics may contain interpolated secrets.
        stop(msg("Docker failed. Check Engine, Compose and .env",
                 "Ошибка Docker. Проверьте Engine, Compose и .env",
                 "Памылка Docker. Праверце Engine, Compose і .env") + " (" + args[0] + ")")


def validate(config):
    services = config["services"]
    env = services["backend"]["environment"]
    if env.get("SINOUT_EDITION") != "solo" or env.get("DEPLOYMENT_MODE") != "self-hosted":
        stop(msg("Personal installations only", "Только для персональной установки",
                 "Толькі для персанальнай устаноўкі"))
    values = {k: env.get(k) for k in ("MEILI_KEY", "MINIO_PASSWORD", "JWT_SECRET", "ENCRYPTION_KEY")}
    for service, key in (("postgres", "POSTGRES_PASSWORD"), ("redis", "REDIS_PASSWORD"),
                         ("mcp-server", "MCP_API_KEY"), ("searxng", "SEARXNG_SECRET")):
        values[key] = services[service]["environment"].get(key)
    profiles = []
    if env.get("SEARCH_SERVICE_ENABLED", "").lower() == "true":
        profiles.append("search")
    if env.get("BROWSER_SEARCH_MODE", "off") != "off":
        profiles.append("browser-search")
    token_keys = {"search": "SEARCH_SERVICE_TOKEN", "browser-search": "BROWSER_SEARCH_TOKEN"}
    for profile in profiles:
        key = token_keys[profile]
        values[key] = env.get(key)
        if not re.fullmatch("[a-fA-F0-9]{64,128}", values[key] or ""):
            values[key] = None
    if env.get("ONLYOFFICE_URL"):
        profiles.append("office")
    limits = {"JWT_SECRET": 32, "ENCRYPTION_KEY": 16, "MINIO_PASSWORD": 8, "MEILI_KEY": 16}
    bad = [k for k, v in values.items() if not v or "changeme" in v.lower() or len(v) < limits.get(k, 1)]
    url = env.get("APP_URL") or ""
    if not origin(url) or url == "https://yourdomain.com" or not env.get("CORS_ORIGIN"):
        bad.append("APP_URL/CORS_ORIGIN")
    if bad:
        stop(msg("Check .env", "Проверьте .env", "Праверце .env") + " — " + ", ".join(bad))
    return profiles, url


def health(host):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        try:
            for path in ("/health", "/api/v1/config", "/"):
                with opener.open("http://" + host + ":8090" + path, timeout=4) as response:
                    if response.status != 200:
                        raise ValueError()
                    if path == "/api/v1/config":
                        flags = json.load(response)
                        if not isinstance(flags, dict) or flags.get("solo") is not True or flags.get("cloud") is not False:
                            raise ValueError()
            return
        except (OSError, ValueError):
            time.sleep(2)
    stop(msg("Service check failed", "Проверка запуска не пройдена", "Праверка запуску не пройдзена")
         + " — docker compose logs --tail=60 backend nginx frontend")


def main():
    global lang
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--lang", choices=LANGS, default=lang)
    lang = parser.parse_known_args()[0].lang
    parser.add_argument("-h", "--help", action="help", help=msg("Help", "Справка", "Даведка"))
    parser.description = msg("Install sinoutX Community", "Установка sinoutX Community", "Усталяванне sinoutX Community")
    parser.add_argument("--url", help=msg("Application URL", "Адрес приложения", "Адрас праграмы"))
    parser.add_argument("--yes", action="store_true", help=msg("No prompts", "Без вопросов", "Без пытанняў"))
    parser.add_argument("--check", action="store_true", help=msg("Validate only", "Только проверка", "Толькі праверка"))
    parser.add_argument("--search", action="store_true", help=msg("Search with history", "Поиск с историей", "Пошук з гісторыяй"))
    parser.add_argument("--browser-search", action="store_true", help=msg("Chromium fallback", "Резервный поиск Chromium", "Запасны пошук Chromium"))
    args = parser.parse_args()
    lang = args.lang
    template = Path(".env.example").read_text(encoding="utf-8")
    target = Path(".env")
    if target.is_symlink() or (target.exists() and not target.is_file()):
        stop(msg("Expected a regular .env file", "Нужен обычный файл .env", "Патрэбны звычайны файл .env"))
    existing = target.exists()
    if existing and (args.url or args.search or args.browser_search):
        stop(msg("Existing .env preserved. Omit initial setup flags.",
                 "Файл .env сохранён. Уберите параметры первой установки.",
                 "Файл .env захаваны. Прыбярыце параметры першай устаноўкі."))
    # Compose gives inherited variables precedence over the installation file.
    names = set(re.findall(r"\$\{([A-Z][A-Z0-9_]*)", Path("docker-compose.yml").read_text(encoding="utf-8")))
    conflicts = sorted(names.intersection(os.environ))
    if conflicts:
        stop(msg("Unset shell overrides", "Уберите переменные оболочки", "Прыбярыце зменныя абалонкі")
             + " — " + ", ".join(conflicts))
    if "--wait-timeout" not in docker("compose", "up", "--help"):
        stop(msg("Update Docker Compose", "Обновите Docker Compose", "Абнавіце Docker Compose"))
    if not args.check:
        info = docker("info", "--format", "{{.OSType}} {{.MemTotal}}").split()
        if not info or info[0] != "linux":
            stop(msg("Linux containers required", "Нужны Linux-контейнеры", "Патрэбныя Linux-кантэйнеры"))
        if int(info[1]) < 4 * 1024**3:
            print(msg("Low Docker memory. Recommended minimum 4 GB.",
                      "Мало памяти Docker. Рекомендуется от 4 ГБ.",
                      "Мала памяці Docker. Рэкамендуецца ад 4 ГБ."), file=sys.stderr)
    temporary = None
    try:
        if not existing:
            text = fresh_config(template, args)
            with tempfile.NamedTemporaryFile(mode="w", dir=".", prefix=".env.install-", suffix=".local",
                                             encoding="utf-8", delete=False) as out:
                temporary = Path(out.name)
                out.write(text)
        config = json.loads(docker("compose", "--env-file", str(temporary or target),
                                   "--profile", "*", "config", "--format", "json"))
        profiles, url = validate(config)
        print(msg("Configuration OK", "Конфигурация проверена", "Канфігурацыя праверана"),
              url, *profiles, flush=True)
        if args.check:
            return
        if not existing:
            label = "label=com.docker.compose.project=" + config["name"]
            if docker("volume", "ls", "-q", "--filter", label).strip() or docker("ps", "-aq", "--filter", label).strip():
                stop(msg("Existing data found. Restore the original .env.", "Найдены данные. Восстановите исходный .env.",
                         "Знойдзены даныя. Аднавіце зыходны .env."))
            with socket.socket() as sock:
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                sock.bind(("127.0.0.1", 8090))
                sock.listen(1)
            os.link(temporary, target)  # Atomic, never replace a concurrently created file.
            print(msg("Back up .env separately.", "Сохраните отдельную копию .env.", "Захавайце асобную копію .env."), flush=True)
    finally:
        if temporary:
            temporary.unlink(missing_ok=True)
    flags = [part for profile in profiles for part in ("--profile", profile)]
    docker("compose", "--env-file", ".env", *flags, "up", "-d", "--build", "--wait", "--wait-timeout", "600", live=True)
    host = config["services"]["nginx"]["ports"][0].get("host_ip")
    health(host if host and host != "0.0.0.0" else "127.0.0.1")
    print(msg("Ready", "Готово", "Гатова"), url)


if __name__ == "__main__":
    try:
        main()
    except OSError as error:
        stop(msg("Check files and port 8090", "Проверьте файлы и порт 8090", "Праверце файлы і порт 8090")
             + " — " + str(error.strerror))
