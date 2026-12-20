# Notes API

GET /notes returns HTTP 200 and `{"data":[{"id":"1","text":"Hi"}],"page":1}`.
When the service cannot load notes, return HTTP 503 and `{"error":"unavailable"}`.
The UI shows a visible error and a keyboard-accessible Retry button; activating it repeats the GET.
Success replaces the error with the returned notes without losing the typed draft.
