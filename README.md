# Date Organiser

**A shared space for turning “we should do that someday” into plans.**

Date Organiser helps two people collect ideas, find time together and plan dates in one place. From a quiet evening at home to a longer trip, it brings ideas, availability and planning conversations into a shared workspace.

## My contribution and use of AI

I came up with the idea for Date Organiser and made the decisions behind the project, from its design and features to the algorithms, systems and details of how it works. I directed its development and used AI to generate the code.

## What it does

- **Save ideas together** — keep activities and inspiration in a shared list, then turn them into plans when you are ready.
- **Find time that works for both of you** — add availability and get date suggestions based on the information you have both provided. Unknown availability stays unknown rather than being treated as free time.
- **Explore Date Cards** — browse saved or newly generated ideas and choose which ones to keep or plan.
- **Plan with AI** — discuss an idea, share preferences and request optional live research for details such as places, travel and costs. Research results can include source links.
- **Keep track of plans** — see decisions in your workspace and subscribe to dated plans from a calendar app using a private link.
- **Stay in the loop** — optional browser notifications and scheduled checks can surface suggestions and availability reminders.

The app suggests and helps plan; it does not make bookings or purchases. AI features require an OpenAI connection, and notifications require additional configuration.

## Built with

- **Next.js, React and TypeScript** for the web application
- **Supabase** for authentication and shared workspace data
- **OpenAI API** for conversations, suggestions and optional research
- **Web Push** for optional notifications
- **Node.js test runner** for automated tests

## Try the demo locally

The demo is an isolated preview with example data and replies. It does not perform live web research.

1. Install Node.js 20.9 or newer and run `npm install`.
2. Copy `.env.example` to `.env.local` and set `ALLOW_DEMO_MODE=true`.
3. Run `npm run dev` and open [http://localhost:3000](http://localhost:3000).

To show account access and **Setup** instead, set `ALLOW_DEMO_MODE=false`. If the setting is absent, an unconfigured development server defaults to the demo.

## Development

Run `npm test` for the automated test suite and `npm run build` to create a production build.

## Private shared setup

For a new deployment, open **Setup** in the site. [Setup for couples](docs/setup-for-couples.md) covers hosting, connecting your own Supabase and OpenAI projects, and inviting your partner.

### Manual workspace setup

1. Create a Supabase project and disable public signups in Authentication. Create the two Auth users without sending invitations. After adding both users to the shared workspace in step 2, use the Supabase Auth admin `generateLink({ type: 'recovery', email })` API for each account. Share each returned `hashed_token` privately as a one-time setup code for **Sign up**, or use `https://your-app.example/set-password#token=<hashed_token>` as a private setup link. Passwords require at least eight characters, including an uppercase letter, a lowercase letter, a digit and a special character. The setup page only activates users already present in `members`. Keep service role keys on the server and setup tokens out of query strings.
2. Execute `supabase/schema.sql` once in the Supabase SQL editor. In a separate SQL editor query, replace the two UUIDs with the actual Auth user IDs and names with your own, then run:

```sql
with w as (insert into public.workspaces default values returning id)
insert into public.members(workspace_id,user_id,name)
select w.id, v.user_id::uuid, v.name from w cross join
(values ('FIRST-USER-UUID','First person'),('SECOND-USER-UUID','Second person')) v(user_id,name);
```

3. In Supabase, open **Project Settings → API Keys**. Set `NEXT_PUBLIC_SUPABASE_URL` to the project URL, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` to the publishable key, and `SUPABASE_SECRET_KEY` to the server-only secret key. Existing deployments can still use the legacy `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` variables. Set `DATE_ORGANISER_OPENAI_API_KEY` to this app's OpenAI project key. The standard `OPENAI_API_KEY` variable is also accepted as a fallback. Override the model names in `.env.local` if your OpenAI account supports different model identifiers. Chat and categorisation use the ordinary model. Plan research and background idea analysis use the research model. OpenAI bills model and web search usage to the connected project and applies its configured limits. Date Organiser requires a signed-in member for on-demand AI.
4. Deploy to a Node-compatible HTTPS host with the same environment variables. Keep `.env.local` and service-role credentials secret; never put server keys in `NEXT_PUBLIC_` variables. The supplied example does not create or deploy any infrastructure.

Availability has three states: checked dates are available; other dates up to each person's `knownThrough` date are unavailable; dates beyond it, or without a horizon, are unknown. Keep the horizon current. A suggestion receives an exact date only when matching availability is known.

## Plan research

Open a saved plan with **Plan together**, enable **Add live research**, and send the request. The research assistant asks for the details it still needs. For travel, that can include your departure point, dates or duration, budget, and preferences. For a local date, give the area, date or time window, budget, and any preferences such as dietary needs. The plan can include a suitable hotel for an overnight trip or a specific restaurant for a dinner date, along with transport, a schedule, costs where supported, and source links.

Research runs in the background on GPT-6.1 Terra. After selecting **Add live research**, choose **Faster · Standard** or **Lower cost · Flex** before sending. Both modes use medium reasoning and up to two web searches for ordinary requests. Explicit multi-day or overnight trip requests can use high reasoning and up to four searches. Shorter search context and output limits help conserve tokens. The plan chat shows queue status, model, reasoning effort, and processing tier when available. Select **Stop research** to cancel a pending request. Ordinary chat and suggestions use GPT-6 Luna with medium reasoning and Standard processing. Idea classification uses low reasoning. Set a monthly hard spend limit in the linked OpenAI project to control AI costs.

OpenAI stores the background response so the app can retrieve it after you return. The app saves the result in the shared plan chat first and then attempts to delete the provider copy. If the app never retrieves the response or deletion fails, OpenAI's retention rules apply. Use the plan chat for relevant travel preferences and avoid including private contact or payment details.

For a database installed before background research was added, apply [the research migration](supabase/migrations/20261206_research_jobs.sql) once before starting the updated app. The current baseline schema already includes it.

If your space was already installed, apply [the AI limits migration](supabase/migrations/20261207_remove_daily_ai_limits.sql) in Supabase SQL Editor to remove its daily research limit. New installations already include this change.

## Push and scheduled checks

Set a long random `CRON_SECRET` of at least 24 characters. Run a daily scheduler outside the app that sends an HTTPS GET to `/api/cron` with the header `Authorization: Bearer YOUR_CRON_SECRET`. Keep the secret in the scheduler's secret store. The task rechecks suggestion dates and rotates a week-old card when another eligible saved idea is available. With an OpenAI connection, the task can start one background analysis on Mondays and one on Thursdays (London time) when the saved ideas and decisions being analysed have changed. Terra uses High reasoning and Flex processing. The app adds activity themes under **Settings → Shared memory → From ideas and decisions**. A workspace visit or a later scheduled check can retrieve the result. Analysis uses the linked OpenAI project’s credits.

For notifications, generate VAPID keys with `npx web-push generate-vapid-keys` and set `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` (a contact `mailto:` URL). The task sends at most one alert per person for each suggestion and throttles availability reminders to once per person per week. It removes expired subscriptions and claims notification attempts before sending.

Push requires a supported browser and permission, and only runs while the deployment and external scheduler are operating. On iPhone/iPad, add the site to the Home Screen, open it from there, then enable notifications in the app. Browser/OS restrictions apply; HTTPS is required except on localhost.

Suggestions require acceptance before becoming plans. The app does not book or buy anything. Database policies isolate workspace members; restrict access to the Supabase project, back up its database, and use a separate project for testing.

