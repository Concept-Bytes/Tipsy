#!/usr/bin/env bash
# Installs Tipsy on a Raspberry Pi (tested target: Pi 5, Raspberry Pi OS with desktop).
# Run from the project folder:   bash scripts/install.sh
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WHO="${SUDO_USER:-$USER}"
HOME_DIR="$(getent passwd "$WHO" | cut -d: -f6)"
PORT="${TIPSY_PORT:-8000}"

echo "==> Installing system packages"
sudo apt-get update
# python3-rpi-lgpio provides the RPi.GPIO API on the Pi 5 (the classic RPi.GPIO does not work there).
sudo apt-get install -y python3-venv python3-rpi-lgpio network-manager
CHROMIUM="$(command -v chromium || command -v chromium-browser || true)"
if [ -z "$CHROMIUM" ]; then
  sudo apt-get install -y chromium || sudo apt-get install -y chromium-browser
  CHROMIUM="$(command -v chromium || command -v chromium-browser)"
fi

echo "==> Creating the Python environment"
# --system-site-packages lets the environment use the GPIO library installed by apt.
python3 -m venv --system-site-packages "$DIR/venv"
"$DIR/venv/bin/pip" install --upgrade pip
"$DIR/venv/bin/pip" install -r "$DIR/requirements.txt"

echo "==> Letting Tipsy manage Wi-Fi, restart and shut down"
sudo tee /etc/polkit-1/rules.d/50-tipsy-network.rules >/dev/null <<RULE
polkit.addRule(function(action, subject) {
  if (action.id.indexOf("org.freedesktop.NetworkManager.") == 0 && subject.user == "$WHO") {
    return polkit.Result.YES;
  }
});
RULE
echo "$WHO ALL=(root) NOPASSWD: /usr/bin/systemctl reboot, /usr/bin/systemctl poweroff" | sudo tee /etc/sudoers.d/tipsy >/dev/null
sudo chmod 440 /etc/sudoers.d/tipsy
sudo usermod -aG gpio "$WHO" || true

echo "==> Installing the Tipsy service"
sudo tee /etc/systemd/system/tipsy.service >/dev/null <<UNIT
[Unit]
Description=Tipsy cocktail maker
After=network.target NetworkManager.service

[Service]
User=$WHO
WorkingDirectory=$DIR
Environment=TIPSY_PORT=$PORT
ExecStart=$DIR/venv/bin/python -m tipsy
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable --now tipsy.service

echo "==> Starting the touchscreen in kiosk mode at boot"
chmod +x "$DIR/scripts/kiosk.sh"
LAUNCH="TIPSY_PORT=$PORT $DIR/scripts/kiosk.sh &"
if command -v labwc >/dev/null 2>&1; then
  # Current Raspberry Pi OS desktop (Wayland, labwc)
  mkdir -p "$HOME_DIR/.config/labwc"
  touch "$HOME_DIR/.config/labwc/autostart"
  grep -qF "scripts/kiosk.sh" "$HOME_DIR/.config/labwc/autostart" || echo "$LAUNCH" >> "$HOME_DIR/.config/labwc/autostart"
else
  # Older desktops: a standard autostart entry
  mkdir -p "$HOME_DIR/.config/autostart"
  cat > "$HOME_DIR/.config/autostart/tipsy-kiosk.desktop" <<ENTRY
[Desktop Entry]
Type=Application
Name=Tipsy
Exec=env TIPSY_PORT=$PORT $DIR/scripts/kiosk.sh
ENTRY
fi
sudo chown -R "$WHO":"$WHO" "$HOME_DIR/.config"

# Boot straight to the desktop, logged in, so the kiosk can start.
if command -v raspi-config >/dev/null 2>&1; then
  sudo raspi-config nonint do_boot_behaviour B4 || true
fi

IP="$(hostname -I | awk '{print $1}')"
echo
echo "Tipsy is running."
echo "  Phone page:   http://$IP:$PORT   (or scan the QR code on the touchscreen)"
echo "  Touchscreen:  starts after the next reboot.  sudo reboot"
echo "  Logs:         journalctl -u tipsy -f"
