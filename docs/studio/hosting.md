---
description: Run Studio on a server for the full team, with a login.
---

# Hosting Circuit Studio

When Studio runs on a server, the full team opens one address. All persons then see the newest version of the network in the repo.

::: warning Caution: use a login
Do not put Studio on the internet without a login. Studio has no login, and it shows your full network: devices, addresses, rules, and the names of users and secrets. Put a reverse proxy with a login in front of Studio, or give access only through your VPN.
:::

## The command

```bash
circuit studio --host 0.0.0.0 --allow-host studio.example.com --no-open
```

- For the options, refer to [Start it](/studio/#start-it).
- To compare versions and to show the history, Studio needs `git` on the server and a clone with the full history.
- When Studio compares versions, it temporarily writes the other commit to `.circuit/cache/`. Thus, it needs permission to write there.
- With `--host 0.0.0.0` or an address of the server, Studio does not log in to devices.
- With the default address, `127.0.0.1`, Studio can log in to devices. This is also true for persons who connect through a proxy on the same server.

## With Docker Compose

This procedure runs three containers:

- `sync` pulls your repository each minute.
- `studio` runs Studio.
- `proxy` runs [Caddy](https://caddyserver.com). Caddy gets a certificate for your domain name, and it requests a password.

1. In your DNS, point a name, such as `studio.example.com`, to the server.
2. On the server, clone the repository of your network into a folder with the name `network`.
3. Next to `network`, save two files:
    - `deploy-key`, a deploy key that can only read the repository
    - `known_hosts`, which contains the key of the git host.
4. Run `chmod 600 deploy-key`. Then only the owner of the file can read it.
5. In the same folder, write `compose.yaml`:

    ```yaml
    services:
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

6. Create a password hash for the login:

    ```bash
    docker run --rm caddy:2 caddy hash-password --plaintext 'a long password'
    ```

7. In the same folder, write `Caddyfile`. Replace `<hash>` with the password hash:

    ```
    studio.example.com {
        basic_auth {
            noc <hash>
        }
        reverse_proxy studio:4600
    }
    ```

8. Run `docker compose up -d`, and open `https://studio.example.com`. The browser shows a login prompt. After the login, Studio opens.

### Update Studio

When Studio starts, it reads the `.circuit/version` file of the project, and it runs that version.

1. Run `circuit update` in the project.
2. Commit and push the change.
3. Wait one minute, until the server pulls the commit.
4. Run `docker compose restart studio`.

## Without Docker

The server must have:

- A service that runs `circuit studio`, such as systemd
- A scheduled task that runs `git pull --ff-only` in the clone, such as cron
- A reverse proxy with a login. nginx does not need a special setting.
