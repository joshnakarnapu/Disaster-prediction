import os, requests
import re
import math
import uuid
from datetime import datetime
from flask import Flask, request, jsonify, render_template, session, abort, Response, redirect, send_file
from flask_sqlalchemy import SQLAlchemy
from sqlalchemy.exc import SQLAlchemyError
from werkzeug.security import generate_password_hash, check_password_hash
from werkzeug.utils import secure_filename
from model import predict

app = Flask(__name__)
app.config.update(SECRET_KEY=os.getenv("SECRET_KEY", os.urandom(24)), SESSION_COOKIE_SAMESITE="Strict",
    SQLALCHEMY_DATABASE_URI=os.getenv("DATABASE_URL", "sqlite:///disaster.db"),
    MAX_CONTENT_LENGTH=26 * 1024 * 1024)
db = SQLAlchemy(app)
MAX_REPORT_MEDIA_BYTES = 25 * 1024 * 1024
MAX_REPORT_MEDIA_FILES = 3
REPORT_UPLOAD_DIR = os.path.join(app.instance_path, "uploads")

class Row(db.Model):  # one flexible table: user, history, alert, report, resource, team
    id = db.Column(db.Integer, primary_key=True)
    kind = db.Column(db.String(20), index=True)
    data = db.Column(db.JSON)

def add(kind, **d):
    d.setdefault("time", datetime.now().strftime("%d-%m %H:%M"))
    row = Row(kind=kind, data=d)
    db.session.add(row); db.session.commit()
    return row.id

def rows(kind):
    return [{**r.data, "id": r.id} for r in Row.query.filter_by(kind=kind).order_by(Row.id.desc())]

def admin():
    if session.get("role") != "admin": abort(403)

@app.errorhandler(413)
def request_too_large(_error):
    return jsonify(error="Report uploads may not exceed 25 MB in total."), 413

def report_media_type(filename, header):
    extension = os.path.splitext(filename)[1].lower()
    formats = {
        ".jpg": ("image/jpeg", header.startswith(b"\xff\xd8\xff")),
        ".jpeg": ("image/jpeg", header.startswith(b"\xff\xd8\xff")),
        ".png": ("image/png", header.startswith(b"\x89PNG\r\n\x1a\n")),
        ".gif": ("image/gif", header.startswith((b"GIF87a", b"GIF89a"))),
        ".webp": ("image/webp", len(header) >= 12 and header[:4] == b"RIFF" and header[8:12] == b"WEBP"),
        ".mp4": ("video/mp4", len(header) >= 8 and header[4:8] == b"ftyp"),
        ".m4v": ("video/mp4", len(header) >= 8 and header[4:8] == b"ftyp"),
        ".mov": ("video/quicktime", len(header) >= 8 and header[4:8] == b"ftyp"),
        ".webm": ("video/webm", header.startswith(b"\x1a\x45\xdf\xa3")),
    }
    detected = formats.get(extension)
    if not detected or not detected[1]:
        return None
    return detected[0]

PAGES = ["home", "check", "signin", "dashboard", "prediction", "map", "alerts",
         "resources", "admin", "reports", "history", "compare", "safety"]

@app.get("/")
def index():
    if session.get("role") == "admin":
        return redirect("/dashboard")
    if session.get("role") == "citizen":
        return redirect("/home")
    return redirect("/signin")

@app.get("/<page>")
def page(page):
    if page not in PAGES: abort(404)
    if page == "dashboard" and session.get("role") == "citizen":
        return redirect("/home")
    if page in ("admin", "reports") and session.get("role") != "admin":
        abort(403)
    return render_template("index.html", page=page, user=session.get("user"), role=session.get("role"))

@app.get("/logout")
def logout():
    session.clear()
    return redirect("/signin")

@app.post("/api/auth")
def auth():
    d = request.json or {}
    name = str(d.get("name", "")).strip()
    password = str(d.get("password", ""))
    u = next((u for u in rows("user") if u["name"] == name), None)
    if d["mode"] == "register":
        phone = str(d.get("phone", "")).strip()
        sms_opt_in = bool(d.get("sms_opt_in"))
        if u or name == "admin" or not name or len(password) < 6:
            return {"error": "Choose another name and a password of 6+ characters"}, 400
        if sms_opt_in and not re.fullmatch(r"\+[1-9]\d{7,14}", phone):
            return {"error": "Enter a valid phone number in +countrycode format to opt in to SMS"}, 400
        if phone and not re.fullmatch(r"\+[1-9]\d{7,14}", phone):
            return {"error": "Enter a valid phone number in +countrycode format"}, 400
        add("user", name=name, hash=generate_password_hash(password), phone=phone,
            sms_opt_in=sms_opt_in)
        role = "citizen"
    elif name == "admin" and password == os.getenv("ADMIN_PASSWORD", "admin123"):
        role = "admin"
    elif u and check_password_hash(u["hash"], password):
        role = "citizen"
    else:
        return {"error": "Wrong name or password"}, 401
    session.update(user=name, role=role)
    return {"ok": True}

def assess(name, lat, lon, v):
    res = {**predict(v), "area": name, "lat": lat, "lon": lon, "weather": v}
    add("history", **res)
    if res["score"] >= 55:
        add("alert", area=name, level=res["level"], lat=lat, lon=lon,
            message=f'{res["level"]} {res["type"].lower()} risk in {name}. Move to a safe place and follow officials.')
    return res

@app.get("/api/check")
def check():
    try:
        q = request.args.get("area", "")
        if request.args.get("lat"):
            name, lat, lon = "My location", float(request.args["lat"]), float(request.args["lon"])
        else:
            g = requests.get("https://geocoding-api.open-meteo.com/v1/search",
                             params={"name": q, "count": 1}, timeout=10).json()["results"][0]
            name, lat, lon = g["name"], g["latitude"], g["longitude"]
        w = requests.get("https://api.open-meteo.com/v1/forecast", timeout=10, params={
            "latitude": lat, "longitude": lon, "daily": "precipitation_sum,wind_speed_10m_max",
            "current": "surface_pressure,pressure_msl,relative_humidity_2m", "forecast_days": 1}).json()
        c, day = w["current"], w["daily"]
        return assess(name, lat, lon, {"rain_mm": day["precipitation_sum"][0], "wind_kmh": day["wind_speed_10m_max"][0],
            "pressure_hpa": c["pressure_msl"], "humidity": c["relative_humidity_2m"], "elevation_m": w["elevation"]})
    except Exception:
        return {"error": "Could not get data. Check the area name and your internet."}, 400

@app.post("/api/simulate")  # manual values, for demos
def simulate():
    admin(); d = request.json
    return assess(d["area"], float(d["lat"]), float(d["lon"]), d)

@app.get("/api/data/<kind>")
def data(kind):
    if kind not in ("history", "alert", "report", "resource", "team"): abort(404)
    if kind == "report": admin()
    if kind == "team" and session.get("role") not in ("admin", "citizen"): abort(403)
    items = rows(kind)
    if kind == "alert":
        items = [item for item in items if not item.get("recipient") or
                 (session.get("role") == "citizen" and item["recipient"] == session.get("user"))]
    if kind == "report":
        assignments = {item["report_id"]: item for item in rows("assignment")}
        items = [{**item, "assignment": assignments.get(item["id"])} for item in items]
    if kind == "team" and session.get("role") == "citizen":
        report_ids = {item["id"] for item in rows("report") if item.get("by") == session.get("user")}
        team_names = {item["team_name"] for item in rows("assignment") if item.get("report_id") in report_ids}
        items = [item for item in items if item.get("name") in team_names]
    return jsonify(items[:100])

@app.post("/api/report")
def report():
    if session.get("role") != "citizen": abort(403)
    d = request.form if request.mimetype in ("multipart/form-data", "application/x-www-form-urlencoded") else request.get_json(silent=True) or {}
    if not hasattr(d, "get"):
        return {"error": "Report details are invalid"}, 400
    text = str(d.get("text", "")).strip()
    if not text:
        return {"error": "Report details are required"}, 400

    lat_raw, lon_raw = d.get("lat"), d.get("lon")
    lat_missing = lat_raw is None or not str(lat_raw).strip()
    lon_missing = lon_raw is None or not str(lon_raw).strip()
    if lat_missing != lon_missing:
        return {"error": "Provide both latitude and longitude, or neither"}, 400
    try:
        lat = None if lat_missing else float(lat_raw)
        lon = None if lon_missing else float(lon_raw)
        if lat is not None and (not -90 <= lat <= 90 or not -180 <= lon <= 180):
            raise ValueError("Invalid coordinates")
    except (TypeError, ValueError):
        return {"error": "Report location is invalid"}, 400

    uploads = [item for item in request.files.getlist("media") if item and item.filename]
    if len(uploads) > MAX_REPORT_MEDIA_FILES:
        return {"error": f"Attach no more than {MAX_REPORT_MEDIA_FILES} files to a report"}, 400

    prepared, total_bytes = [], 0
    for upload in uploads:
        header = upload.stream.read(16)
        upload.stream.seek(0)
        media_type = report_media_type(upload.filename, header)
        if not media_type:
            return {"error": "Use JPG, PNG, GIF, WEBP, MP4, M4V, MOV, or WEBM files"}, 400
        content = upload.read()
        total_bytes += len(content)
        if total_bytes > MAX_REPORT_MEDIA_BYTES:
            return {"error": "Report attachments may not exceed 25 MB in total"}, 413
        prepared.append((upload.filename, media_type, content))

    saved_paths = []
    try:
        os.makedirs(REPORT_UPLOAD_DIR, exist_ok=True)
        media = []
        for original_name, media_type, content in prepared:
            extension = os.path.splitext(original_name)[1].lower()
            stored_name = uuid.uuid4().hex + extension
            path = os.path.join(REPORT_UPLOAD_DIR, stored_name)
            with open(path, "xb") as output:
                output.write(content)
            saved_paths.append(path)
            media.append({
                "filename": stored_name,
                "name": secure_filename(original_name)[:120] or "attachment" + extension,
                "type": media_type,
                "size": len(content)
            })

        report_row = Row(kind="report", data={
            "text": text[:500], "lat": lat, "lon": lon, "by": session["user"],
            "media": media, "time": datetime.now().strftime("%d-%m %H:%M")
        })
        db.session.add(report_row)
        db.session.commit()
    except (OSError, SQLAlchemyError):
        db.session.rollback()
        for path in saved_paths:
            try:
                os.remove(path)
            except OSError:
                app.logger.exception("Unable to clean up a failed report upload")
        app.logger.exception("Unable to save citizen report")
        return {"error": "Could not save the report and its attachments"}, 500
    return {"ok": True, "report_id": report_row.id}

@app.get("/api/report/<int:report_id>/media/<filename>")
def report_media(report_id, filename):
    report_row = Row.query.filter_by(id=report_id, kind="report").first_or_404()
    if session.get("role") != "admin" and not (
        session.get("role") == "citizen" and report_row.data.get("by") == session.get("user")
    ):
        abort(404)
    attachment = next((item for item in report_row.data.get("media", [])
                       if item.get("filename") == filename), None)
    if not attachment:
        abort(404)
    path = os.path.join(REPORT_UPLOAD_DIR, attachment["filename"])
    if not os.path.isfile(path):
        abort(404)
    response = send_file(path, mimetype=attachment["type"], as_attachment=False,
                         download_name=attachment["name"], conditional=True, max_age=0)
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response

@app.post("/api/report/<int:report_id>/reply")
def reply_report(report_id):
    admin()
    report_row = Row.query.filter_by(id=report_id, kind="report").first_or_404()
    d = request.json or {}
    message = str(d.get("message", "")).strip()[:500]
    recipient = report_row.data.get("by")
    citizen = next((user for user in rows("user") if user["name"] == recipient), None)
    if not citizen:
        return {"error": "This report has no registered citizen account for a private reply."}, 400
    if not message:
        return {"error": "Enter a voice message to send"}, 400
    alert_id = add("alert", area="Private report reply", level="Admin response",
                   message=message, channel="voice", recipient=recipient,
                   report_id=report_id, sent_by=session.get("user"))
    return {"ok": True, "alert_id": alert_id}

@app.get("/api/my/assignments")
def my_assignments():
    if session.get("role") != "citizen": abort(403)
    reports = [item for item in rows("report") if item.get("by") == session.get("user")]
    report_ids = {item["id"] for item in reports}
    assignments = {item["report_id"]: item for item in rows("assignment")
                   if item.get("report_id") in report_ids}
    teams = {item["name"]: item for item in rows("team")}
    result = []
    for report in reports:
        assignment = assignments.get(report["id"])
        if not assignment:
            continue
        team = teams.get(assignment["team_name"], {})
        result.append({
            "report_id": report["id"], "report_text": report["text"], "time": report["time"],
            "team_name": assignment["team_name"], "team_lat": team.get("lat"),
            "team_lon": team.get("lon"), "team_updated_at": team.get("updated_at")
        })
    return jsonify(result)

@app.post("/api/team/register")
def register_team():
    admin()
    d = request.json or {}
    name = str(d.get("name", "")).strip()
    if not name or len(name) > 80:
        return {"error": "Enter a rescue team name (up to 80 characters)"}, 400
    if any(team["name"].casefold() == name.casefold() for team in rows("team")):
        return {"error": "A rescue team with that name already exists"}, 409
    add("team", name=name, lat=None, lon=None, updated_at=None)
    return {"ok": True}

@app.post("/api/team")  # a rescue team phone posts its GPS here
def team():
    admin()
    d = request.json
    if not isinstance(d, dict):
        return {"error": "Team location data is required"}, 400
    name = str(d.get("name", "")).strip()
    try:
        lat, lon = float(d["lat"]), float(d["lon"])
    except (KeyError, TypeError, ValueError):
        return {"error": "Valid team coordinates are required"}, 400
    if not name or not (-90 <= lat <= 90) or not (-180 <= lon <= 180):
        return {"error": "Provide a team name and valid coordinates"}, 400
    team_row = Row.query.filter_by(kind="team").filter(Row.data["name"].as_string() == name).first()
    if not team_row:
        return {"error": "Register this rescue team before sharing its location"}, 404
    team_data = dict(team_row.data)
    team_data.update(lat=lat, lon=lon, updated_at=datetime.now().astimezone().isoformat())
    team_row.data = team_data
    db.session.commit()
    return {"ok": True}

@app.post("/api/report/<int:report_id>/assign")
def assign_report(report_id):
    admin()
    report_row = Row.query.filter_by(id=report_id, kind="report").first_or_404()
    d = request.json or {}
    team_name = str(d.get("team_name", "")).strip()
    reporter = report_row.data.get("by")
    if not any(user["name"] == reporter for user in rows("user")):
        return {"error": "Only reports from registered citizens can have a trackable team assignment"}, 400
    team = next((item for item in rows("team") if item["name"] == team_name), None)
    if not team:
        return {"error": "Choose a registered rescue team"}, 400
    existing = [item for item in rows("assignment") if item.get("report_id") == report_row.id]
    if existing:
        Row.query.filter(Row.id.in_([item["id"] for item in existing])).delete(synchronize_session=False)
    add("assignment", report_id=report_row.id, team_name=team_name,
        assigned_by=session.get("user"), status="assigned")
    return {"ok": True, "team_name": team_name}

@app.post("/api/resource")
def resource():
    admin(); d = request.json
    add("resource", item=d["item"], quantity=max(0, int(d["quantity"])))
    return {"ok": True}

@app.get("/api/allocate")
def allocate():
    latest = {}
    for h in rows("history"): latest.setdefault(h["area"], h)
    areas = sorted((h for h in latest.values() if h["score"] >= 35), key=lambda h: -h["score"])
    stock, total = {}, sum(a["score"] for a in areas)
    for r in rows("resource"): stock.setdefault(r["item"], r["quantity"])
    return {"stock": stock, "plan": [{"priority": i+1, "area": a["area"], "score": a["score"],
        **{k: q*a["score"]//total for k, q in stock.items()}} for i, a in enumerate(areas)]}

@app.get("/api/safe-areas")
def safe_areas():
    try:
        lat, lon = float(request.args["lat"]), float(request.args["lon"])
        radius = min(max(int(request.args.get("radius", 10000)), 1000), 25000)
        if not (-90 <= lat <= 90) or not (-180 <= lon <= 180):
            raise ValueError("Invalid coordinates")
    except (KeyError, TypeError, ValueError):
        return {"error": "Valid latitude and longitude are required"}, 400

    query = f"""[out:json][timeout:8];
      (node(around:{radius},{lat},{lon})[amenity=shelter];
       way(around:{radius},{lat},{lon})[amenity=shelter];
       node(around:{radius},{lat},{lon})[emergency=shelter];
       way(around:{radius},{lat},{lon})[emergency=shelter];
       node(around:{radius},{lat},{lon})[emergency=assembly_point];
       way(around:{radius},{lat},{lon})[emergency=assembly_point];);
      out center tags;"""
    try:
        response = requests.post("https://overpass-api.de/api/interpreter",
                                 data={"data": query}, timeout=12)
        response.raise_for_status()
        elements = response.json().get("elements", [])
    except (requests.RequestException, ValueError):
        return {"error": "Nearby shelter data is unavailable right now. Follow local emergency guidance."}, 502

    places = []
    for element in elements:
        tags = element.get("tags", {})
        point = element.get("center", element)
        place_lat, place_lon = point.get("lat"), point.get("lon")
        if place_lat is None or place_lon is None:
            continue
        dlat, dlon = math.radians(place_lat - lat), math.radians(place_lon - lon)
        h = math.sin(dlat / 2) ** 2 + math.cos(math.radians(lat)) * math.cos(math.radians(place_lat)) * math.sin(dlon / 2) ** 2
        distance = int(6371000 * 2 * math.atan2(math.sqrt(h), math.sqrt(1 - h)))
        places.append({"name": tags.get("name", "Mapped shelter or assembly point"),
                       "type": tags.get("emergency", tags.get("amenity", "shelter")),
                       "lat": place_lat, "lon": place_lon, "distance_m": distance})
    places.sort(key=lambda place: place["distance_m"])
    return {"places": places[:15], "source": "OpenStreetMap",
            "notice": "Map listings are suggestions, not confirmation that a site is open or safe. Follow official instructions."}

@app.post("/api/notify")
def notify():
    admin()
    d = request.json or {}
    area = str(d.get("area", "")).strip()[:100]
    message = str(d.get("message", "")).strip()[:500]
    level = str(d.get("level", "Alert")).strip()[:30]
    channel = d.get("channel", "voice")
    if not message or channel not in ("voice", "sms", "both"):
        return {"error": "Provide an alert message and choose voice, SMS, or both"}, 400

    recipients = [u for u in rows("user") if u.get("sms_opt_in") and u.get("phone")]
    sid, token, sender = (os.getenv(k) for k in ("TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER"))
    if channel in ("sms", "both"):
        if not all((sid, token, sender)):
            return {"error": "SMS is not configured. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM_NUMBER."}, 503
        if not recipients:
            return {"error": "No citizens have opted in to SMS alerts."}, 400

    alert_message = f"{level}{' for ' + area if area else ''}: {message}"
    add("alert", area=area or "All areas", level=level, message=alert_message,
        channel=channel, sent_by=session.get("user"))
    sent = 0
    failures = 0
    if channel in ("sms", "both"):
        for citizen in recipients:
            try:
                result = requests.post(
                    f"https://api.twilio.com/2010-04-01/Accounts/{sid}/Messages.json",
                    auth=(sid, token), data={"From": sender, "To": citizen["phone"], "Body": alert_message},
                    timeout=15)
                result.raise_for_status()
                sent += 1
            except requests.RequestException:
                failures += 1
    if failures:
        return {"error": f"Alert saved; {sent} SMS sent and {failures} failed.", "sent": sent, "failed": failures}, 502
    return {"ok": True, "sent": sent, "recipients": len(recipients) if channel in ("sms", "both") else 0}

@app.get("/api/voice")  # ElevenLabs if a key is set; otherwise the browser speaks
def voice():
    key = os.getenv("ELEVENLABS_API_KEY")
    if not key: abort(404)
    alert_id = request.args.get("alert_id")
    if alert_id:
        try:
            row = Row.query.filter_by(id=int(alert_id), kind="alert").first_or_404()
        except ValueError:
            abort(404)
        alert = row.data
        recipient = alert.get("recipient")
        if recipient and (session.get("role") != "citizen" or session.get("user") != recipient):
            abort(404)
    else:
        alerts = [item for item in rows("alert") if not item.get("recipient") or
                  (session.get("role") == "citizen" and item["recipient"] == session.get("user"))]
        if not alerts: abort(404)
        alert = alerts[0]
    if alert.get("channel") == "sms": abort(404)
    r = requests.post(f'https://api.elevenlabs.io/v1/text-to-speech/{os.getenv("VOICE_ID", "21m00Tcm4TlvDq8ikWAM")}',
        headers={"xi-api-key": key}, json={"text": alert["message"], "model_id": "eleven_multilingual_v2"}, timeout=30)
    r.raise_for_status()
    return Response(r.content, mimetype="audio/mpeg")

with app.app_context():
    db.create_all()
    if not rows("resource"):
        for item, q in [("Rescue teams", 10), ("Boats", 25), ("Food kits", 2000)]:
            add("resource", item=item, quantity=q)

if __name__ == "__main__":
    app.run(debug=False, port=5000)
