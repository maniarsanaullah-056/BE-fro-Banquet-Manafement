# Banquet Management Backend

This is the separate Node.js, Express and MongoDB backend for the React Banquet Management System. It includes MongoDB-backed admin accounts and sessions, hall and booking management, a payment and refund ledger, invoices, expenses, reports, contact messages and customer ratings.

## Run on Windows

Use Node.js 22.16 or newer and a MongoDB replica set. A MongoDB Atlas deployment can also be used. Extract the files into your backend folder and open PowerShell in the folder containing `package.json`.

```powershell
npm ci
Copy-Item .env.example .env
```

Open `.env` and set the values below.

| Setting | Value |
|---|---|
| `MONGODB_URI` | Your replica-set connection URI. The sample points to a local `rs0`. |
| `MONGODB_DB` | Database name, such as `banquet`. |
| `FRONTEND_ORIGIN` | The React website origin, usually `http://localhost:5173`. Set the port Vite prints. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Your first admin's email and a password of at least 12 characters. |
| `PORT`, `HOST` | Defaults to port `5000` on `127.0.0.1`. |
| `COOKIE_SECURE` | Keep `false` for local HTTP. Use `true` when serving through HTTPS. |

```powershell
npm run admin:create
npm run dev
```

Check the server from a second PowerShell terminal:

```powershell
Invoke-RestMethod http://localhost:5000/api/health
```

Expected response fields are `status: ok` and `database: mongodb`. After creating the admin, you can remove `ADMIN_PASSWORD` from `.env`. The database stores a password hash. To run without the file watcher, use `npm start`.

### Local replica set option

With MongoDB Server and `mongosh` installed, create a dedicated database directory. Use a free port if a MongoDB Windows service is already listening on port 27017.

```powershell
New-Item -ItemType Directory -Force C:\data\banquet-rs
mongod --dbpath C:\data\banquet-rs --replSet rs0 --bind_ip localhost --port 27017
```

From a second terminal, initialize this dedicated replica set once:

```powershell
mongosh "mongodb://localhost:27017/?directConnection=true" --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'localhost:27017'}]})"
```

Use `mongodb://localhost:27017/?replicaSet=rs0` in `.env`. Wait for the member to become primary. Keep the MongoDB terminal open when running the API.

## API map

All endpoints below use the `/api` prefix. Login returns an HttpOnly session cookie. Keep the returned cookie for admin requests. JSON validation errors return `error` and, where available, `fields`. Conflicts return HTTP 409.

| Workflow | Endpoint | Access |
|---|---|---|
| Database health | `GET /health` | Public |
| Admin session | `POST /auth/login`, `GET /auth/me`, `POST /auth/logout` | Login public, profile private |
| Admin profile and password | `PATCH /auth/me`, `PATCH /auth/password` | Admin |
| Active halls and availability | `GET /halls`, `GET /availability` | Public |
| Request and track booking | `POST /bookings`, `POST /bookings/track` | Public |
| Create and manage halls | `POST /admin/halls`, `PATCH or DELETE /admin/halls/:id` | Admin |
| Create and manage bookings | `POST /admin/bookings`, `PATCH or DELETE /admin/bookings/:id`, `PATCH /admin/bookings/:id/status` | Admin |
| Payment and refund ledger | `POST /admin/payments`, `DELETE /admin/payments/:id` | Admin |
| Invoice data | `GET /admin/invoices/:id` | Admin |
| Expenses | `POST /admin/expenses`, `PATCH or DELETE /admin/expenses/:id` | Admin |
| Chart and table data | `GET /admin/bootstrap`, `GET /admin/reports/summary` | Admin |
| Business settings | `GET or PATCH /admin/settings` | Admin |
| Contact and feedback | `POST /customer-inbox/messages`, `POST /customer-inbox/feedback` | Public |
| Shared inbox | `GET /customer-inbox` | Admin |

The booking API uses the React form field names, including `eventDate` (`YYYY-MM-DD`), `startTime` and `endTime` (`HH:mm`), and `guestCount`. A public request is always pending and is priced using the hall's current per-event price, matching the current React quote. An admin can specify the booking total. Booking confirmation and payment/refund writes run in MongoDB transactions. Amounts are stored in paisa and returned in PKR. The invoice endpoint returns booking, transactions, totals and settings for the existing React print view. Calendar events are derived from booking rows in the bootstrap response.

## Connect the existing React frontend

This ZIP contains the backend and an API helper. The existing React project still needs its local data calls wired to these API routes. See [frontend-integration/README.md](frontend-integration/README.md) for the component mapping and Vite proxy instructions.

## Keep an existing local dataset

Export a JSON backup from the old app's **Admin → Settings** screen. If you used its SQLite inbox, retain a copy of `.banquet-data/customer-inbox.sqlite`. The importer accepts the old JSON file and optionally that SQLite file. It preserves IDs, references and payment links, and does not import the old browser login credentials.

```powershell
npm run import:legacy -- "C:\path\banquet-backup.json"
npm run import:legacy -- "C:\path\banquet-backup.json" --sqlite "C:\path\customer-inbox.sqlite"
npm run import:legacy -- "C:\path\banquet-backup.json" --sqlite "C:\path\customer-inbox.sqlite" --apply
```

The first two commands are dry runs. Pass only the JSON path and `--apply` if there is no SQLite inbox. Apply requires an empty business database. The admin account may already exist. Keep the backup so you can compare record counts and amounts after importing.

## Run the tests

```powershell
npm test
$env:MONGODB_TEST_URI = "mongodb://localhost:27017/?replicaSet=rs0"
npm run test:integration
```

Integration tests create and remove randomly named test databases on the server specified by `MONGODB_TEST_URI`. Use a disposable or local test deployment that permits those databases. The suite covers authentication, validation, simultaneous booking confirmations and payments, refund limits, invoice balances, contacts, feedback, reports and legacy import.

## Common setup errors

- **Cannot connect to MongoDB**. Check the URI and whether the local MongoDB process is running. For Atlas, check its database user credentials and your IP access entry.
- **Booking and payment writes require a MongoDB replica set**. Configure the local replica set or use an Atlas replica-set URI.
- **This website origin is not allowed**. Match `FRONTEND_ORIGIN` to the exact Vite URL and restart the API. Use the Vite proxy for browser calls.
- **Sign in as an admin**. Confirm that login succeeds and the browser fetch includes credentials. Keep `COOKIE_SECURE=false` for local HTTP.
- **Port already in use**. Change `PORT` and update the Vite proxy target to match.

### Admin password recovery
On the trusted backend computer run `npm run admin:recovery -- admin@example.com` (replace with your actual admin login email). The command issues a private, random 15-minute one-time recovery code; it does not change the password. Open Admin Login, select Forgot Password, and submit your email, recovery code and new password (12–128 characters). A successful reset invalidates existing sessions and consumes the code. Generating a new code invalidates the previous one. Do not share the code or put it in logs, Git, or chat. Email delivery is not configured; the code must be issued by someone with trusted backend/database access.
