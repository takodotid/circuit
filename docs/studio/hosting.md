---
description: Run Studio on a server for the whole team, behind a login.
---

# Hosting Circuit Studio

Run Studio on a server, and the whole team opens one address to see the network as the repo has it now.

::: warning Put it behind a login
Studio has no login. It shows your whole design: devices, addresses, rules, and the names of users and secrets. Never put it on the internet as is. Put a login in front (a reverse proxy) or keep it on your VPN.
:::

## The command

```bash
circuit studio --host 0.0.0.0 --allow-host studio.example.com --no-open
```

- The options are in [Start it](/studio/#start-it).
- Compare and history need `git` on the server, and a clone with its full history.
- With `--host 0.0.0.0` or a server's address, Studio never logs in to devices. With the default, `127.0.0.1`, it can, also for people who come through a proxy on the same server.

## With Docker Compose

This runs three containers:

- `sync` pulls your repository every minute.
- `studio` runs Studio.
- `proxy` runs [Caddy](https://caddyserver.com), which gets a certificate for your name and asks for a password.

1. Point a name, such as `studio.example.com`, at the server.
2. On the server, clone your network's repository into a folder named `network`.
3. Beside `network`, save two files:
    - `deploy-key`, a deploy key that can only read the repository. Run `chmod 600 deploy-key`, so only its owner can read it.
    - `known_hosts`, with the git host's key.
4. Beside them, write `compose.yaml`:

    ```yaml
    services:
        # Pulls the network's repository every minute. Studio sees each change.
        sync:
            image: alpine/git
            entrypoint: ["sh", "-c", "while true; do git -c safe.directory=/network -C /network pull --ff-only --quiet; sleep 60; done"]
            volumes:
                - ./network:/network
                - ./deploy-key:/root/.ssh/id_ed25519:ro
                - ./known_hosts:/root/.ssh/known_hosts:ro
            restart: unless-stopped

        studio:
            image: debian:stable-slim
            working_dir: /network
            command: >
                sh -c "apt-get update && apt-get install -y --no-install-recommends curl ca-certificates git openssh-client &&
                git config --global --add safe.directory '*' &&
                curl -fsSL https://circuit.tako.id/install | CIRCUIT_NO_SETUP=1 sh &&
                /root/.local/bin/circuit studio --host 0.0.0.0 --allow-host studio.example.com --no-open"
            volumes:
                - ./network:/network
            restart: unless-stopped

        proxy:
            image: caddy:2
            ports: ["80:80", "443:443"]
            volumes:
                - ./Caddyfile:/etc/caddy/Caddyfile:ro
                - caddy-data:/data
            restart: unless-stopped

    volumes:
        caddy-data:
    ```

5. Make a password hash for the login:

    ```bash
    docker run --rm caddy:2 caddy hash-password --plaintext 'a long password'
    ```

6. Beside `compose.yaml`, write `Caddyfile`, with the hash in place of `<hash>`:

    ```
    studio.example.com {
        basic_auth {
            noc <hash>
        }
        reverse_proxy studio:4600
    }
    ```

7. Run `docker compose up -d`, and open `https://studio.example.com`.

### Update Studio

Studio runs the version in the project's `.circuit/version`, which it reads when it starts.

1. Run `circuit update` in the project, commit, and push.
2. Once the server has pulled it, run `docker compose restart studio`.

## Without Docker

Anything that keeps a clone pulled and the command running works: systemd for `circuit studio`, cron for `git pull --ff-only`, and the proxy you already have. nginx needs no extra setting.
