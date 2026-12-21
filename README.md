# MC Mod Hub

One search box for Minecraft mods, add-ons, packs, shaders, maps and skins. MC Mod Hub searches Modrinth, CurseForge, Hangar, SpigotMC, GitHub and about eight other sites at once and merges the results into a single table.

The good parts:

- **Everything in one table.** Sort and filter by edition (Java or Bedrock), game version, downloads and dates.
- **Browse without typing.** Category tiles for mods, modpacks, resource packs, shaders, Bedrock add-ons and more, plus a notice board of what's new.
- **Install to your server.** Mount your server's mods folder and install or update mods with one click.

Image: [allornothing/mc-mod-hub](https://hub.docker.com/r/allornothing/mc-mod-hub) · Source: [aon082910/mc-mod-hub](https://github.com/aon082910/mc-mod-hub)

## Install

**Unraid:** Copy `templates/mc-mod-hub.xml` into `/boot/config/plugins/dockerMan/templates-user/`, then Docker tab → Add Container and pick `mc-mod-hub`.

The container starts as root, fixes ownership of `/data`, then runs as `PUID`/`PGID` (default 99/100). Your mods folder (`/mods`) is not changed, so that user must be able to write to it.

**Docker:**

```bash
docker run -d --name mc-mod-hub -p 8080:8080 \
  -v /mnt/user/appdata/mc-mod-hub:/data \
  allornothing/mc-mod-hub:latest
```

| Setting | Default | What it's for |
|---|---|---|
| Port | `8080` | Web UI |
| `/data` | `/mnt/user/appdata/mc-mod-hub` | Database and saved keys |
| `/mods` | none | Optional: your Minecraft server's mods folder |
| `AUTH_USERNAME` | `aon0829` | Name of the admin account, set on first start. Changing it later does not rename the account |
| `TRUSTED_PROXIES` | empty | Comma list of IPs or CIDRs of a reverse proxy that sends `X-Forwarded-For`. Set it when the app sits behind a tunnel or reverse proxy (see "Behind a tunnel or reverse proxy" below). Empty by default |
| `CORS_ORIGINS` | empty | Extra full origins (`https://other.example`) allowed to make signed-in changes. Rarely needed |
| `COOKIE_SECURE` | off | Set `1` to always mark the sign-in cookie `Secure` (HTTPS only). Without it the cookie is `Secure` when the request came over HTTPS |

No password ships with the app. Sign-in follows the AoN Sign-In Spec 2.1.0: argon2id passwords (12 characters or more), sessions stored as hashes in the database (30 days at most), 10 failed tries per address and username per 15 minutes, and 50 failed tries per address (over all usernames) per 15 minutes. Pages send `Referrer-Policy: same-origin`, so signed-in changes also work from a plain `http://<LAN address>`. The second step with an authenticator app and single sign-on of Spec 2.0 are not part of MC Mod Hub.

## First run

1. Start the container and open its log (Unraid: Docker tab > mc-mod-hub > Logs). It shows a line like `first login setup code XXXX-XXXX-XXXX-XXXX`.
2. From your local network, open `http://<unraid-ip>:8080/admin.html`. The page shows "Set a password with a setup code".
3. Enter the username (`aon0829` unless you set `AUTH_USERNAME`), the code and a new password twice. The code works once. Five wrong codes make a new one in the log.
4. Paste in a CurseForge key and a YouTube Data API key if you want those sources. Modrinth, Hangar, Spiget and most others need no key. Keys live in the database, so you can swap them anytime.

Setup is refused from outside your local network. Requests that arrive through a Cloudflare tunnel or another proxy (they carry `X-Forwarded-For` or `Cf-Connecting-IP`) never count as local, even though they come from `127.0.0.1` or `172.17.x`. Signing in with a password works from anywhere.

**Forgot the password?** Run `docker exec mc-mod-hub mc-mod-hub reset-password`. It clears the password and signs out every browser. Within a minute the container log shows a new setup code; use it as in step 3.

## Behind a tunnel or reverse proxy

If MC Mod Hub is reached through a Cloudflare tunnel or any other reverse proxy, set `TRUSTED_PROXIES` to the address of that proxy (the address the app sees the proxy connecting from, for example `172.17.0.1` or `127.0.0.1` for cloudflared on the same host). The proxy must send the real visitor address in `X-Forwarded-For`.

`TRUSTED_PROXIES` is empty by default (the Unraid template and `docker-compose.yml` do not set it). If you leave it empty behind a proxy, every visitor shares the proxy's address. Since Spec 2.1.0 (S-RATE-4), 50 failed sign-ins from one address in 15 minutes block that address for every username, also the owner, for up to 15 minutes. Behind a proxy that is not listed in `TRUSTED_PROXIES`, that means any 50 wrong passwords from anyone on the internet lock you out of signing in. Without a proxy (direct access on your local network) you do not need to set anything.

## Upgrading from 1.11 or older

Older versions had one shared admin password and no username. On the first start of this version:

- The admin account `aon0829` (or `AUTH_USERNAME`) is created with your old password, so you sign in with username `aon0829` and the same password. It is re-hashed to argon2id at that sign-in.
- If the old password was the old default `admin`, or is the value of the `ADMIN_PASSWORD` variable, it is not kept: the log shows a setup code instead (see First run).
- `ADMIN_PASSWORD`, `SESSION_SECRET` and `TRUST_PROXY` are no longer read as settings. The log warns while they are set; remove them from the container settings. Use `TRUSTED_PROXIES` in place of `TRUST_PROXY`.
- While `ADMIN_PASSWORD` is set, every start checks it against the admin password. If they match, the password is cleared and the log shows a setup code (see First run), because anyone who can read the container settings could sign in. A password you changed is kept. The setup refuses the `ADMIN_PASSWORD` value as the new password.
- Everyone is signed out once. Settings, API keys, sources and the mods folder are not changed.

Back up `/mnt/user/appdata/mc-mod-hub` before upgrading. An older version started on the upgraded database cannot read the new password: it prints a new random admin password in its log instead.

## Help

[Open an issue](https://github.com/aon082910/mc-mod-hub/issues). MIT licensed.
