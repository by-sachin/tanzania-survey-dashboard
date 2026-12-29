# Security Policy — Oyu Green AQWA Dashboard

## Supported Versions
Only the latest published release of the **AQWA** Android APK and the `main` branch of this dashboard receive security updates.

## Reporting a Vulnerability
Do **not** open a public issue with sensitive details or credentials. Report security vulnerabilities directly to the project administrator (`admin@oyugreen.com`).

## Security Controls in Place
- Strict Content Security Policy (CSP) and HTTPS-only backend communication.
- Server-side authentication and RBAC enforced on every protected API route in Google Apps Script.
- Salted HMAC-SHA256 password hashing with login brute-force lockout and Form Builder edit-unlock tokens.
- Anti-clickjacking frame protection and automated secret/syntax CI checks on every push and pull request.
- Hardware-backed Android Keystore (AES-256-GCM) token encryption and PBKDF2 offline auth on mobile devices.
