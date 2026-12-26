import numpy as np, shap
from sklearn.ensemble import RandomForestRegressor

FEATURES = ["rain_mm", "wind_kmh", "pressure_hpa", "humidity", "elevation_m"]

def _train():
    # SYNTHETIC demo data. Replace with real historical records (e.g. IMD) here.
    r = np.random.default_rng(1)
    X = r.uniform([0, 0, 950, 30, 0], [300, 200, 1025, 100, 500], (4000, 5))
    rain, wind, pres, hum, elev = X.T
    flood = rain/300*70 + hum/100*10 + np.clip(1-elev/100, 0, 1)*20
    cyc = wind/200*65 + np.clip((1010-pres)/60, 0, 1)*35
    return [RandomForestRegressor(60, max_depth=10, random_state=1).fit(X, y) for y in (flood, cyc)]

MODELS = _train()
EXPLAINERS = [shap.TreeExplainer(m) for m in MODELS]

def predict(values):
    x = np.array([[float(values[f]) for f in FEATURES]])
    scores = [float(m.predict(x)[0]) for m in MODELS]
    i = int(scores[1] > scores[0])
    s = round(scores[i])
    why = sorted(zip(FEATURES, EXPLAINERS[i].shap_values(x)[0]), key=lambda p: -abs(p[1]))
    return {"flood": round(scores[0]), "cyclone": round(scores[1]), "score": s,
            "type": ["Flood", "Cyclone"][i],
            "level": "Severe" if s >= 75 else "High" if s >= 55 else "Moderate" if s >= 35 else "Low",
            "why": [{"factor": f, "effect": round(float(v), 1)} for f, v in why]}
