# Private Access with LAN & Tailscale

Vyntra is designed **never** to require public router port forwarding.

## 1. Local LAN Access
By default, Vyntra listens on `0.0.0.0:3000`. Restrict inbound traffic with `ufw` so only your local subnet and Tailscale interface can reach port `3000`:

```bash
sudo ufw default deny incoming
sudo ufw allow in on tailscale0 to any port 3000 proto tcp
sudo ufw allow from 192.168.1.0/24 to any port 3000 proto tcp
sudo ufw enable
```

## 2. Remote Access via Tailscale (No Public Exposure)
1. Install Tailscale on your Kali Linux PC:
   ```bash
   curl -fsSL https://tailscale.com/install.sh | sh
   sudo tailscale up
   ```
2. Find your private Tailscale IP:
   ```bash
   tailscale ip -4
   ```
3. Optional HTTPS via Tailscale Serve (keeps traffic inside your tailnet):
   ```bash
   sudo tailscale serve --bg 3000
   ```
4. Open `http://<tailscale-ip>:3000` (or your `https://<machine>.<tailnet>.ts.net` URL) from any device on your tailnet.

## 3. Mandatory Application Auth
Even over Tailscale or LAN, Vyntra enforces full session authentication, strict per-user ownership isolation, and role checks on every API, streaming, download, and monitoring request. Never disable authentication for trusted networks.
