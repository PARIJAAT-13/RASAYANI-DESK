# Rasayani Desk — Optional ₹0 Local Voice-Cloner (`services/voice-cloner`)

This self-contained Python FastAPI microservice speaks **any dynamic WhatsApp reminder text in your own uploaded voice** using open-source **Coqui XTTS-v2** on CPU or GPU at **₹0/month**.

> **Zero-Python Alternative Included:** You do **NOT** have to run this service to use voice reminders!
> - **`uploaded_clip` mode** plays your exact recorded/uploaded voice alert as a WhatsApp PTT voice note with zero Python or GPU setup.
> - **Automatic Fallback (`msedge-tts`)** speaks Indian English (`en-IN-NeerjaNeural`), Hindi (`hi-IN-SwaraNeural`), and Telugu (`te-IN-ShrutiNeural`) automatically whenever `127.0.0.1:8020` is offline.

---

## 3-Line Windows PowerShell Setup

Open PowerShell in `services\voice-cloner` (Python 3.10 or 3.11 recommended):

```powershell
python -m venv .venv; .\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn server:app --host 127.0.0.1 --port 8020
```

## Verify Health

- Health endpoint: `http://127.0.0.1:8020/health`
- Synthesis endpoint (default in Rasayani Desk): `http://127.0.0.1:8020/synthesize`
- Or click **Test Health** inside **Rasayani Desk → Settings → Connections & APIs → Voice Clone Engine**.
