# dockpeek-ext

A personal fork of [Dockpeek](https://github.com/dockpeek/dockpeek) — a lightweight, self-hosted Docker dashboard for viewing and managing running containers.

Original project and author: [dockpeek/dockpeek](https://github.com/dockpeek/dockpeek) (by **dockpeek**, MIT License).

The original README is preserved at [README.original.md](README.original.md).

## Column visibility

Columns can be hidden from the table using the column menu (the icon next to the search bar). Toggle a column off to hide it; click **Reset all** to show everything again. Column visibility is saved in the browser via `localStorage`.

The Traefik and Tags columns can also be hidden deployment-wide with `TRAEFIK_LABELS=false` and `TAGS=false`.

## Container actions

An **Actions** column (between Ports and Image) provides Start, Stop, and Restart buttons based on the container's current state. Actions are disabled by default; enable them with `CONTAINER_ACTIONS_ENABLE=true`. The Docker socket must be writable (remove `:ro`) and socket proxies must allow POST/start/stop/restart.

## Versioning

Fork versions follow `<upstream>-ext.<fork-semver>`, based on upstream Dockpeek `1.7.3`:

- Current version: `1.7.3-ext.1.0.0` (stored in [`VERSION`](VERSION))
- Git tags: `v1.7.3-ext.1.0.0`
- Push to `main`: image tags `main` and `sha-<short>`
- Push a matching version tag: image tags `1.7.3-ext.1.0.0` and `latest`

To release a new version:

```bash
echo "1.7.3-ext.1.0.0" > VERSION
git commit -am "release 1.7.3-ext.1.0.0"
git tag v1.7.3-ext.1.0.0
git push origin main --tags
```

## Planned additions

- RAM usage charts

## Usage

Run the published image on a Fedora server via Docker Compose:

```yaml
image: ghcr.io/kaliszando/dockpeek-ext:1.7.3-ext.1.0.0
```

Mount `/var/run/docker.sock` and expose port `3421:8000` (see the original README for setup details). Use pinned version tags on the server rather than `latest`.
