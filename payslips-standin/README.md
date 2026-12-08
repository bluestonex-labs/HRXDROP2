# Payslips stand-in service (local only)

A stand-in for the payslips service, so the Payslips page can be built and tried
locally before the real service exists. **It is never deployed** and is not part of
the app build. Delete this folder once the real payslips service is available.

- Answers the same addresses the app calls on the real service (`/payslips/...`), as
  proposed in section 6 of the HRX Payslip Design Plan.
- Uses made-up people (`@example.test`) and dummy payslips only, kept in memory.
- Needs nothing installed: plain Node.

## Run

```bash
node payslips-standin/server.js
```

It listens on port 4005. `hrx2026/ui5.yaml` sends the app's `/payslips` calls there
when the app runs locally (`npm run start-noflp` in `hrx2026`).

## Who you are

The real service reads the signed-in person from their sign-in token, and decides
"payslip admin" from the PayslipAdmin role assigned in the BTP cockpit. Locally there
is no sign-in, so the stand-in keeps a current user you can switch while testing
(the app never calls this):

- `http://localhost:4005/standin/signin?as=helen.marsh@example.test` - an employee
- `http://localhost:4005/standin/signin?as=sam.evans@example.test&admin=true` - a payslip admin

Reload the app after switching.

## Trying an upload and a release

- `http://localhost:4005/standin/sample.zip` - a zip of this month's dummy payslips,
  some with things to fix; `?kind=old` gives older months (history), `?kind=released` payslips for months already released.
- "Release in 15 minutes" goes after 20 seconds here, so it can be tried.
- Everything resets when the stand-in restarts.
