# Set up Date Organiser for two people

One person sets up the server and pays for its AI usage. Both partners use the same web address, with separate accounts and one private workspace.

## 1. Launch your copy of Date Organiser

1. Deploy your copy as one Node server on an HTTPS host with private, writable storage. Run `npm install`, `npm run build`, and `npm start` on the host. Date Organiser requires Node.js 20.9 or newer.
2. Generate a private setup access code. Set it as `DATE_ORGANISER_SETUP_TOKEN` in the host’s environment settings.
3. Set `DATE_ORGANISER_CONFIG_DIR` to a folder on the persistent storage. Keep that folder private and available across redeployments.

```sh
node -e "console.log(require('node:crypto').randomBytes(24).toString('base64url'))"
```

For local testing, set the setup code in `.env.local`, run `npm run dev`, and open `http://127.0.0.1:3000/setup`. The app uses `.date-organiser` in the project folder by default.

## 2. Prepare your Supabase and OpenAI projects

1. Create a project in your Supabase account. In **Authentication**, turn off public signups and keep email authentication enabled.
2. Run [the Date Organiser schema](../supabase/schema.sql) once in the Supabase SQL Editor. If your existing project already has the Date Organiser schema from before partner pairing, run [the partner pairing migration](../supabase/migrations/20261206_partner_pairing.sql) instead.
3. Open **Connect → App Frameworks → Next.js** in your project. Copy the `https://…supabase.co` value from `NEXT_PUBLIC_SUPABASE_URL` into **Supabase project URL**. Copy the publishable and secret keys from **Settings → API Keys**. [Supabase Connect instructions](https://supabase.com/library/docs/nextjs/client) · [Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys)
4. Create a project key in the OpenAI account that will pay for usage. Keep it private and monitor the project’s usage. [OpenAI API key safety](https://help.openai.com/en/articles/5112595-best-practices-for-api-key-safety)

## 3. Finish setup in the browser

1. Open **Setup** on your own HTTPS site. You can also go directly to `https://your-app.example/setup`.
2. Enter the setup access code, your Supabase details, your OpenAI key, and your name and email.
3. Finish setup. The app creates your workspace and opens **Set your password**. Use at least eight characters, including an uppercase letter, a lowercase letter, a number and a special character.

Your keys are saved on your server. Treat the configuration file like any other secret file when backing up your deployment.

If the first password setup link expires, an operator with access to the installation folder can reissue it with the command below. Use the same owner email and site address, and run the command with the server’s `DATE_ORGANISER_CONFIG_DIR` setting.

```sh
node scripts/setup-owner.mjs --email alex@example.com --name "Alex" --url https://your-app.example
```

## 4. Invite your partner

1. Open **Settings → Invite partner**.
2. Enter your partner’s name and email. Generate a code and send it privately to that partner.
3. Your partner opens your site, selects **Sign up**, pastes the code and chooses a password.

The code fills the second seat in your workspace. It lasts up to 24 hours and works once. Generating a new code replaces the previous one. Both partners then use **Sign in** with their own email and password.

## 5. Verify it on both phones

1. Sign in separately on both phones using the same HTTPS address.
2. Add an idea on one phone and check that it appears on the other after refreshing.
3. Try an AI request and check your OpenAI project’s usage. For detailed research and notifications, see [the app README](../README.md).

## Use a shared ChatGPT Sites address

Each couple runs its own HTTPS copy of the Node app. The shared site host registers your server origin and both account emails. Your server stores your Supabase and OpenAI keys.

1. On the shared site, select **Setup** and enter your registered owner email. Complete the service connection and choose your password on your own server.
2. Return to the shared site and sign in. Generate your partner’s code under **Settings → Invite partner**.
3. Give your partner the same shared site address and the complete code. They enter it under **Sign up**, then both of you sign in at the shared address.

The shared site operator sets `DATE_ORGANISER_SPACES` and `DATE_ORGANISER_SESSION_KEY` in the Sites runtime. The registry is a JSON array with one entry per private backend, for example `[{"origin":"https://dates.your-domain.com","emails":["alex@example.com","andi@example.net"]}]`. The owner email comes first. Each email and origin can appear only once. Use a randomly generated session key of at least 32 characters and keep both runtime values out of source control.

## Sites-hosted Worker

The Sites-hosted Worker uses one site address for all couples. Each couple connects an individual Supabase project through **Setup**. ChatGPT verifies the owner email during setup and verifies the partner email on the first redemption. Both people can then use **Sign in** with their Date Organiser credentials.

1. Create or open your Supabase project. Install the Date Organiser SQL if the project is new. Keep email authentication enabled and disable public sign-ups in Supabase. For an existing Date Organiser installation, use your existing owner password and keep the existing project and data.
2. Open **Setup** on the Sites-hosted Worker. Verify your email, then enter the project URL, publishable key, secret key, your name and your Date Organiser password.
3. Finish the required **OpenAI (WIF)** setup. The in-app OpenAI guide at `/setup/guide/openai` explains how to add API credits, set the recommended $5 monthly project hard limit, and map the space’s exact subject to a project service account. The service account needs access to create, retrieve and delete Responses. The linked API project pays for usage. [OpenAI workload identity federation](https://developers.openai.com/api/docs/guides/workload-identity-federation)
4. Open **Settings → Invite partner**. Give your partner the invite code. They open the shared link, select **Sign up**, verify the email you invited, and enter the code and password. An already registered Supabase partner uses their existing password.

For the Site operator, run `npm run build:sites:native` and package `dist/server/index.js` with a hosting manifest declaring `"d1":"DB"` and the SQL migrations from `sites-hub/native/drizzle`. The manifest must also declare the `mcp` capability for recurring updates. Configure `DATE_ORGANISER_SESSION_KEY`, `DATE_ORGANISER_NATIVE_ORIGIN`, and `DATE_ORGANISER_WIF_JWK` as Sites runtime settings. The latter is the Site’s private RSA JWK with a `kid`. The Worker exposes only the public key at `/.well-known/jwks.json`.

Set `DATE_ORGANISER_OPERATOR_EMAIL` to the email authorized to call `refresh_date_suggestions`. A daily Sites schedule can invoke the Site’s MCP tool and repeat calls with each returned `nextCursor` until it is null. Set `DATE_ORGANISER_VAPID_PUBLIC_KEY`, `DATE_ORGANISER_VAPID_PRIVATE_KEY`, and `DATE_ORGANISER_VAPID_SUBJECT` to enable device notifications.
