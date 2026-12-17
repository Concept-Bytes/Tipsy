# Tipsy, the AI cocktail maker

Tipsy is a Raspberry Pi cocktail machine. It drives up to 12 pumps through a custom
board, shows a touchscreen menu on a round display, and uses OpenAI to invent recipes
for whatever is on your pumps and to draw each drink.

This is Tipsy 2: one engine, a round-first touchscreen UI, and a phone page you open
by scanning a QR code on the machine. The original Pygame and Streamlit code is in
[`legacy/`](legacy/).

## What is in the box

| Part | Where | What it does |
|---|---|---|
| Engine | `tipsy/` | Owns the pumps, recipes, settings, Wi-Fi and artwork. Serves both screens. |
| Touchscreen | `web/kiosk/` | 720 x 720 round UI: swipe through drinks, pour, stop, settings, Wi-Fi. |
| Phone page | `web/app/` | Menu, recipe editing, pump setup, calibration, AI menu writing, settings. |
| Board | `PCB Board Production/` | Gerbers, BOM and placement files for the pump driver board. |

## Hardware

- Raspberry Pi 5 (a Pi 4 also works)
- Waveshare 4 inch round display, 720 x 720, with touch
- The Tipsy board: 12 L9110S motor drivers, one per pump
- Up to 12 peristaltic pumps

Pump wiring (BCM pin numbers, as used by `tipsy/store.py`):

| Pump | IA | IB | | Pump | IA | IB |
|---|---|---|---|---|---|---|
| 1 | 17 | 4 | | 7 | 20 | 21 |
| 2 | 22 | 27 | | 8 | 16 | 12 |
| 3 | 9 | 10 | | 9 | 7 | 8 |
| 4 | 5 | 11 | | 10 | 25 | 24 |
| 5 | 13 | 6 | | 11 | 23 | 18 |
| 6 | 26 | 19 | | 12 | 15 | 14 |

If every pump runs the wrong way, turn on **Reverse all pumps** in Settings. If one
pump does, open that pump on the phone page and turn on **Runs backwards**.

The board files in `PCB Board Production/` can be sent to a PCB manufacturer as they are.

![The Tipsy board](./board.jpg)

## Install on the Pi

Start from Raspberry Pi OS with desktop, with the display working.

```bash
git clone https://github.com/Concept-Bytes/Tipsy
cd Tipsy
bash scripts/install.sh
sudo reboot
```

The installer:

- installs Python packages into `venv/`, and `python3-rpi-lgpio` for GPIO
  (the classic `RPi.GPIO` package does not work on the Pi 5)
- runs Tipsy as a service that starts at boot (`tipsy.service`)
- opens the touchscreen UI full screen in Chromium at login
- lets Tipsy change Wi-Fi networks, restart and shut down

After the reboot the screen shows a welcome page. Connect Wi-Fi there, then scan the
QR code to finish setup on your phone.

### Setting up without Wi-Fi

If Tipsy starts with no network, after about 40 seconds it opens its own network,
**Tipsy-Setup** (password `tipsytipsy`). On the touchscreen, go to Settings, Wi-Fi,
Use phone. Scan the first QR code to join that network and the second to open Tipsy,
then pick your home Wi-Fi. Your phone drops off when Tipsy switches networks, so
rejoin your home Wi-Fi and scan the QR code on the screen again.

## Using it

**Touchscreen.** Swipe to browse, tap the drink, choose Single or Double. The ring
fills as the drink pours and Stop is always on screen. The gear at the top opens
Wi-Fi, pumps, priming, emptying and flushing the lines, pour speed and power.

**Phone page.** Scan the QR code under Settings, Phone app.

- **Menu**: pour, edit amounts, favorite, redraw or delete a drink.
- **Bar**: type what is on each pump. Tune a pump to test or calibrate it.
- **Create**: ask the bartender for a new menu, or build a drink with sliders.
- **Settings**: OpenAI key, pouring options, Wi-Fi, restart.

Drinks that need an ingredient you have not loaded stay on the menu, greyed out,
and say what is missing.

### Calibration and speed

Out of the box every pump is assumed to take 8 seconds per ounce. To make pours
accurate, calibrate each pump: Tipsy runs it for 10 seconds and you enter how many
ounces came out.

The pumps already run at full power, so software cannot make one pump faster.
Two things do shorten a drink:

- **Load the same ingredient on two pumps.** Tipsy splits the pour between them, which
  halves the wait for a big mixer.
- **Pumps at once** in Settings (default 4). A drink takes about as long as its largest
  pour when all its ingredients run together.

Beyond that, speed comes from hardware: supply voltage up to the pump's rating, wider
tubing, or higher-flow pumps within what the L9110S drivers can supply.

### AI models

Add your OpenAI key on the phone page. Tipsy asks the API which models your key can
use and picks a small chat model for recipes and a fast image model for pictures, so
it keeps working when models are retired. To pin specific models, open
**Choose the AI models yourself** in Settings.

## Updates

Tipsy looks at this GitHub repository about a minute after it starts and every six
hours after that. When there is something new, **Update** in the touchscreen settings
and **Software** on the phone page show it. Tap Update and Tipsy downloads the new
code, installs any new packages and reboots. Nothing is installed until you tap.

- Tipsy follows the branch it was cloned from, so it must be installed with `git clone`.
- Your drinks, pumps and settings are in `data/`, which updates never touch.
- If files were edited by hand on the Pi, the update stops instead of overwriting them.

## Run it on a laptop

No Pi needed. Pumps and Wi-Fi are simulated.

```bash
python3 -m venv venv && source venv/bin/activate
pip install -r requirements.txt
python -m tipsy
```

Then open <http://localhost:8000/kiosk/> for the touchscreen and
<http://localhost:8000/> for the phone page.

Tests: `pip install pytest httpx && python -m pytest tests`

## Where your data lives

Everything about your bar is in `data/` (ignored by git): `settings.json`,
`pumps.json`, `drinks.json` and `images/`. Back up that folder to keep your setup.
On first start Tipsy fills it from `seed/`, or from an old `pump_config.json`,
`cocktails.json`, `drink_logos/` and `.env` if you are upgrading from Tipsy 1.

Environment variables: `TIPSY_PORT` (default 8000), `TIPSY_DATA_DIR`,
`TIPSY_LOG=DEBUG` for verbose logs. Nothing can force simulated pumps: a Pi always
drives its real pumps, and a computer without GPIO pins always simulates them.

## Troubleshooting

**Pump check.** Settings on either screen has a Pump check. It reports whether Tipsy
is driving real pins, which GPIO library is installed, whether Tipsy may open the GPIO
devices, whether another program (such as an old Tipsy 1 still starting at boot) holds
the pins, whether SPI, Serial, 1-Wire or an audio overlay has taken pump pins, how each
pin is set up, and recent errors. **Copy report** gives it as text. The **signal test**
pulses each pump and reads the pins back: if it passes and a pump still does not move,
the fault is pump power, the board or the plug. From a shell: `python -m tipsy.diagnostics`

Plain GPIO needs nothing enabled in `raspi-config`. The opposite matters: SPI takes the
pins for pumps 3, 4 and 9, the serial port takes pump 12, and 1-Wire takes pump 1, so
those must be off under Interface Options.

- **Screen is blank after boot**: check the service with `journalctl -u tipsy -f`, and
  that the Pi boots to the desktop with auto-login.
- **Pumps do nothing**: on a Pi, Tipsy notices when its pump library is missing or is
  the old `RPi.GPIO` that cannot drive a Pi 5, installs `rpi-lgpio` by itself at
  startup and switches to real pumps. If that fails (usually no Wi-Fi yet), Settings
  shows **Fix pumps** with the reason; tap it to try again.
- **Wi-Fi list is empty or joining fails**: Tipsy uses NetworkManager (`nmcli`). Run
  the installer again to restore its permission to manage networks.
- **The bartender fails**: use **Test key** in Settings. The message from OpenAI is
  shown as is.

## Fonts

Caprasimo and Instrument Sans, both under the SIL Open Font License.
