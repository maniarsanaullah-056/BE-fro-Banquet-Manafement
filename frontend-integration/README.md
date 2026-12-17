# Connect the Banquet React app

Keep the backend and frontend folders separate. Copy `api.js` into the React project as `src/services/api.js`.

Replace the React project's temporary SQLite middleware with a Vite API proxy. Remove the `createCustomerInbox` import and its middleware plugin from the Vite configuration, keep `react()`, and add the following.

```js
server: { proxy: { '/api': 'http://127.0.0.1:5000' } }
```

Use the matching API server port. In production, route the same `/api` prefix to Express through the web server. The React app and the API should share the HTTPS origin.

| React entry point | Wiring |
|---|---|
| `AuthContext.jsx` | Login with `POST /auth/login`, check the session with `GET /auth/me`, and logout with `POST /auth/logout`. Read `result.admin`. Provision admins with the backend script. Replace or hide the frontend signup flow. |
| `DataContext.jsx` | For an authenticated admin, load `GET /admin/bootstrap`. Its six top-level keys match the current context. Make mutations async and refresh after successful writes. For public screens, load only `GET /halls`. |
| `BookingPage.jsx` | Await `POST /bookings` and use the returned booking reference for the success page. Use `GET /availability` with the four time/hall fields. Pass the returned public booking to the success screen using router state. |
| `BookingStatusPage.jsx` | Send `{ reference, phone }` to `POST /bookings/track`. Render `result.booking` and `result.financials`. Do not preload admin bookings in the public app. |
| `PaymentsPage.jsx` and `InvoicesPage.jsx` | Send original form fields to `POST /admin/payments`, then refresh data. Use `GET /admin/invoices/:id` for the invoice, with payment history and server totals. |
| `ContactPage.jsx` and `FeedbackForm.jsx` | The current POST paths already match. With the proxy, those submissions go to Express. |
| `CustomerInboxPage.jsx` | Load `GET /customer-inbox` after admin login. Replace the legacy inbox password prompt with the shared admin session. |
| `SettingsPage.jsx` | Update business fields via `PATCH /admin/settings`, profile via `PATCH /auth/me`, and password via `PATCH /auth/password` with `{ currentPassword, newPassword }`. Use the backend importer for old backups. |

Sample integration calls:

```js
import { api } from './services/api';

const session = await api('/auth/login', { method: 'POST', data: { email, password } });
const adminData = await api('/admin/bootstrap');
const result = await api('/admin/payments', { method: 'POST', data: paymentForm });
const inbox = await api('/customer-inbox');
```

For public booking requests, use the API-provided total in the success view. Update the React error handling to display the server message and any field-specific errors. A server restart after modifying the Vite proxy is required.
