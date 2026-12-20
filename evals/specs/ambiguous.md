# Notes API

GET /notes returns an array of notes, for example `[{"id":"1","text":"Hi"}]`.
All successful API responses must use the envelope `{"data": ..., "page": 1}`.

The application must handle failures gracefully. The exact error states and recovery behavior will be decided later.
