# jonzor.dev — Self-Hosted Infrastructure & Web Apps

This repository contains the source code and Docker configuration for my personal portfolio, web apps, and file-sharing subdomains.

Everything is self-hosted on my home Linux server. I use Cloudflare Tunnels to securely expose the internal Docker network to the internet without opening any ports on my router. I made this repo public mostly so I could link to it from my portfolio as an example of my infrastructure setup. It's not really built to be a plug-and-play template for other people to deploy, but feel free to poke around the code.

## The Setup

The stack is orchestrated with Docker Compose, running isolated Nginx, Apache, and Node.js containers that serve five subdomains through a single Cloudflare Tunnel:

### 1. Main Portfolio (`jonzor.dev`)
My personal website detailing my background as an M.Sc. Software Engineering student at BTH, along with my skills and current projects. Kept it lightweight with vanilla HTML, CSS, and JS.

### 2. File Directory (`files.jonzor.dev`)
A subdomain served via Apache & PHP that I use to easily share files.
* **Study Materials:** I host old exams and notes.
* **Markdown Viewer:** A custom Markdown parser/viewer in JavaScript (`viewer.html`).
* **Misc:** Random builds and side projects (like a mobile game `.apk`).

*(Note: The actual hosted files and shared directories are excluded from this public repo via `.gitignore` so I can swap them out directly on the server).*

### 3. Imposter Game (`imposter.jonzor.dev`)
A lightweight, mobile-first "pass-the-phone" party game. Built with pure Vanilla HTML, CSS, and JS, relying on local state management and array shuffling to assign secret words and roles to players offline.

### 4. Linktree (`linktree.jonzor.dev`)
A custom, lightweight link-in-bio page built with vanilla HTML, CSS, and JS, served via Nginx.

### 5. Transfer (`transfer.jonzor.dev`)
A lightweight, browser-based file transfer tool for sending files between any two devices.
* **Room Pairing:** Generates a 6-character room code and QR code for quick joining (max 2 peers per room, with in-memory rate limiting on room creation).
* **Direct P2P + Relay Fallback:** Uses WebRTC DataChannels (via STUN/TURN) to stream files directly in 64 KB chunks. If a direct P2P connection cannot be established within 4 seconds (e.g., due to CGNAT or strict browser privacy settings), it seamlessly falls back to an encrypted WebSocket (`wss://`) relay through the Node.js server.
* **Minimal Backend:** Built with raw Node.js (`http` + `ws`—no heavy web frameworks), containerized with `node:20-alpine`.

## Workflow & Deployment

I keep all active development inside a local maintenance workspace (`*-dev/` directories). Once changes are tested and ready, I sync them straight to the host's mounted production volumes (`*-files/` and `file-data/`) using `rsync -av`, pushing updates live immediately without cluttering the running containers.

## Project Structure

```text
.
├── docker-compose.yml     # Orchestrates all services + Cloudflare Tunnel
├── Dockerfile             # Custom image build for the Apache/PHP file server
├── apache-config.conf     # Apache virtual host configuration
├── commands.txt           # Maintenance & deployment helper commands
├── website-dev/           # jonzor.dev source
├── file-data-dev/         # files.jonzor.dev source (PHP API + Markdown viewer)
├── imposter-dev/          # imposter.jonzor.dev source
├── linktree-dev/          # linktree.jonzor.dev source
└── transfer-dev/          # transfer.jonzor.dev source (Dockerfile + Node.js server + public/)
