# AI-Based Disaster Prediction, Emergency Alert and Resource Allocation System

## Run (Python 3.10 to 3.12, VS Code terminal)
    python -m venv venv
    venv\Scripts\activate        (Mac/Linux: source venv/bin/activate)
    pip install -r requirements.txt
    python app.py

Open http://127.0.0.1:5000. New visitors land on citizen registration. Existing citizens and admins use the same sign-in page. Demo admin login: `admin` / `admin123`; set `ADMIN_PASSWORD` before deployment.

## Roles and features
- Admin dashboard: latest risk scores by area, priority-based stock allocation, team locations, citizen reports, and alert dispatch.
- Admins can open Citizen reports, assign a registered rescue team, and type a private voice reply for the report author. The reply remains pending until that citizen signs in and enables voice alerts in an open page.
- Admin Operations: update available stock, register rescue teams, and share a team's device location. Sharing lasts only while that page is open.
- Citizens: check an area or device location, see nearby mapped shelters for moderate-or-higher risk, track the team assigned to their own report, review precautions, and send reports with up to 3 image/video attachments (25 MB total).
- Report attachments are stored privately; only the reporting citizen and admins can view them.
- Voice and vibration alerts play only in open admin/citizen browser pages where the user has enabled alerts for that page. Enable them separately on each device/page; browsers require a user gesture for audio and vibration. Private report replies are visible only to the reporting citizen. Vibration support depends on the device and browser.
- Citizen phone numbers are optional. SMS opt-in requires a phone number in international `+countrycode` format. Admin SMS delivery is sent only to opted-in accounts.

## SMS configuration (Twilio)
Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM_NUMBER` in the server environment. SMS is sent only when an admin explicitly chooses SMS or both channels. Without these settings, voice/vibration alerts still work but SMS dispatch is unavailable.

## Optional
- MySQL: set `DATABASE_URL=mysql+pymysql://user:pass@localhost/disaster`
- ElevenLabs voice: set `ELEVENLABS_API_KEY` (otherwise the browser voice is used)

## Limits
- The Random Forest is trained on synthetic data. This demo is not an official forecast or warning service.
- Weather comes from Open-Meteo. Internet is needed for weather, maps, and mapped shelter searches.
- Shelter suggestions come from OpenStreetMap and may be incomplete, closed, or unsuitable. Always follow local emergency authorities.
- Phone GPS needs HTTPS (e.g. a tunnel), not a plain LAN address. Browser alerts and team location sharing work only while their pages are open.
- Alert text is in English.
