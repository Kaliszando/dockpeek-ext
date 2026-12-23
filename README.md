# dockpeek-ext

A personal fork of [Dockpeek](https://github.com/dockpeek/dockpeek) — a lightweight, self-hosted Docker dashboard for viewing and managing running containers.

Original project and author: [dockpeek/dockpeek](https://github.com/dockpeek/dockpeek) (by **dockpeek**, MIT License).

The original README is preserved at [README.original.md](README.original.md).

## Column visibility

Columns can be hidden from the table using the column menu (the icon next to the search bar). Toggle a column off to hide it; click **Reset all** to show everything again. Column visibility is saved in the browser via `localStorage`.

The Traefik and Tags columns can also be hidden deployment-wide with `TRAEFIK_LABELS=false` and `TAGS=false`.

## Container actions

An **Actions** column (between Ports and Image) provides Start, Stop, and Restart buttons based on the container's current state. Actions are disabled by default; enable them with `CONTAINER_ACTIONS_ENABLE=true`. The Docker socket must be writable (remove `:ro`) and socket proxies must allow POST/start/stop/restart.

## Planned additions

- RAM usage charts
- GitHub Actions Docker image build

## Usage

Run the image from this fork on a Fedora server via Docker Compose, mounting `/var/run/docker.sock` and exposing port `3420` (see the original README for setup details).
