import React from 'react';
import { ExternalLink } from 'lucide-react';

export function SetupGuideTabs({ active }: { active: 'supabase' | 'openai' }) {
  return <nav className="auth-tabs setup-guide-tabs" aria-label="Setup guides">
    <a href="/setup/guide" aria-current={active === 'supabase' ? 'page' : undefined}>Supabase</a>
    <a href="/setup/guide/openai" aria-current={active === 'openai' ? 'page' : undefined}>OpenAI (WIF)</a>
  </nav>;
}

export function NativeOpenAiGuide() {
  return <main className="login-shell setup-shell setup-guide-shell">
    <article className="setup-card setup-guide-card native-setup-guide">
      <header className="setup-brand"><span className="brand-mark">d.</span><span>Date Organiser</span></header>
      <SetupGuideTabs active="openai" />
      <h1 className="setup-heading">Connect OpenAI.</h1>
      <p className="setup-lead">Workload Identity Federation (WIF) is required. Finish the <a href="/setup/guide">Supabase setup</a> first. The owner connects one OpenAI project for both partners. WIF handles authentication without an API key.</p>

      <section aria-labelledby="openai-project-heading">
        <h2 id="openai-project-heading">1. Choose or create an OpenAI API project</h2>
        <div className="setup-guide-body">
          <p>Sign in to the <a href="https://platform.openai.com/" target="_blank" rel="noreferrer">OpenAI API Platform</a>. Select the API organization you want to pay for usage, then open the project selector at the top of the page.</p>
          <dl className="setup-guide-url-example">
            <dt><strong>Use an existing project</strong></dt>
            <dd>Select the project you want to use, such as <strong>Default project</strong>. The project's limits cover all API usage in that project.</dd>
            <dt><strong>Create a separate project</strong></dt>
            <dd>Choose <strong>Create project</strong> and enter a name such as <code>Date Organiser</code>. If the form asks for <strong>Data and Inference Residency</strong>, choose <strong>Global</strong> for the standard setup. Select <strong>Create</strong>. The organization owner can create projects.</dd>
          </dl>
          <p>A separate project lets you set a spending limit just for Date Organiser. Remember which project you chose. You will set its limits in step 3 and select it again in the <strong>Project</strong> field when creating the mapping.</p>
          <p><a href="https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform" target="_blank" rel="noreferrer">OpenAI project setup instructions<ExternalLink size={11} aria-hidden="true" /></a></p>
        </div>
      </section>

      <section aria-labelledby="openai-cost-heading">
        <h2 id="openai-cost-heading">2. Fund your OpenAI API account</h2>
        <div className="setup-guide-body">
          <p><strong>AI usage is paid.</strong> Usage is tracked under the project you connect and billed to the organization that owns it. The credits you buy here are shared across that organization's API projects. API billing is separate from your ChatGPT subscription.</p>
          <ol>
            <li>Open <a href="https://platform.openai.com/settings/organization/billing/overview" target="_blank" rel="noreferrer">OpenAI API Billing</a> in the organization that owns your project.</li>
            <li>Choose <strong>Add payment details</strong> if needed, then <strong>Buy credits</strong> or <strong>Add to credit balance</strong>. We recommend starting with <strong>$5 in prepaid credits</strong>, the minimum purchase.</li>
            <li>Turn off <strong>Use auto-reload</strong> before confirming if you want to top up manually. If you already have API credits, you can use that balance.</li>
          </ol>
          <p><a href="https://help.openai.com/en/articles/8264644-setting-up-and-managing-prepaid-api-billing" target="_blank" rel="noreferrer">OpenAI prepaid billing instructions<ExternalLink size={11} aria-hidden="true" /></a></p>
        </div>
      </section>

      <section aria-labelledby="openai-limit-heading">
        <h2 id="openai-limit-heading">3. Set the project limit and check model access</h2>
        <div className="setup-guide-body">
          <div className="setup-guide-url-example">
            <p>We recommend setting a <strong>$5 monthly project hard spend limit</strong>.</p>
            <ol>
              <li>In the OpenAI API Platform, select your project under <strong>Settings → Projects</strong> and open its <strong>Limits</strong>.</li>
              <li>Under <strong>Spend</strong>, choose <strong>Edit spend limit</strong> and enter <strong>$5</strong> in <strong>Monthly spend limit</strong>.</li>
              <li>Turn on <strong>Enforce a hard limit</strong>, then select <strong>Save</strong>, if that option is available for your account.</li>
            </ol>
          </div>
          <p>In the same <strong>Limits</strong> page, check <strong>Model usage</strong> if the project restricts which models can run. Allow <strong>GPT-6 Luna</strong> for chat and <strong>GPT-6.1 Terra</strong> for research and idea analysis.</p>
          <p>The project hard limit covers all callers in that project, including Date Organiser’s WIF requests. A key-level limit applies only to traffic using that key. Spend alerts notify you by email. Spend tracking can lag, so usage may go slightly over $5 before OpenAI starts rejecting new requests.</p>
          <p><a href="https://developers.openai.com/api/docs/guides/spend-limits" target="_blank" rel="noreferrer">OpenAI spend limit instructions<ExternalLink size={11} aria-hidden="true" /></a></p>
        </div>
      </section>

      <section aria-labelledby="openai-use-heading">
        <h2 id="openai-use-heading">How AI works in your shared space</h2>
        <div className="setup-guide-body">
          <ul>
            <li><strong>Daily suggestions</strong> picks one recommendation per London day from your saved ideas and shared availability. Use <strong>Previous day</strong> and <strong>Next day</strong> to go back up to three calendar days. Open <strong>Date Cards mode</strong> to browse more ideas whenever you like.</li>
            <li>For current listings, prices or venue details, open a saved plan with <strong>Plan together</strong> and select <strong>Add live research</strong>. Choose <strong>Faster · Standard</strong> for a more responsive search or <strong>Lower cost · Flex</strong> if you can wait. Flex can take longer or have limited capacity. Research starts when you send your message.</li>
            <li>Simple searches use medium reasoning and up to two web searches. Explicit multi-day or overnight trip requests can use high reasoning and up to four searches. The research card shows OpenAI’s progress and settings when available. Select <strong>Stop research</strong> to cancel an unfinished request.</li>
            <li>Chat and suggestions draw on saved ideas and shared activity preferences. General chat and <strong>Plan together</strong> can also save your usual location, budget, access and dietary needs. Chat asks before reusing those details in a new plan or live research. Tell it when a preference changes. View or reset shared preferences in <strong>Settings → Shared memory</strong>.</li>
            <li>On Mondays and Thursdays (London time), the scheduled task can group your saved ideas and planned or completed dates into one background analysis. Terra uses <strong>High</strong> reasoning and <strong>Flex</strong> processing. The result appears under <strong>Shared memory → From ideas and decisions</strong>. Changes to a plan's date alone do not trigger analysis. New analyses use the connected OpenAI project’s credits.</li>
            <li>Choose <strong>New chat</strong> to start a fresh conversation. Date Organiser keeps the newest chat and two previous general chats. Starting another removes the oldest. Chats opened from a saved plan stay with that plan.</li>
            <li>Mark your free days in <strong>Availability</strong>. A heart marks a saved decision. For a multi-day plan, the heart sits on a strip that spans its booked dates. Select the strip to open the decision. Days beyond your known calendar stay unknown unless you mark them free.</li>
            <li>In <strong>Availability → Subscribe to calendar</strong>, create a private link for your phone. Each dated decision appears as an all-day event. Your calendar app refreshes the subscription on its own schedule. Use <strong>Disconnect calendar</strong> to turn off your link.</li>
            <li>Under <strong>Ideas → Generate an idea</strong>, review a new idea and choose <strong>Accept</strong> to add it to your list or <strong>Deny</strong> to discard it.</li>
            <li>Turn on <strong>Date Cards mode</strong> in <strong>Suggestions</strong> to browse saved and new activities with your partner. Tap X on a saved idea to choose <strong>Keep idea</strong> or <strong>Delete idea</strong>. Kept cards can be revisited with the back arrow, up to three skipped cards. Deleting an idea removes it from Ideas and the deck. You share up to five upcoming cards. If the queue runs out, <strong>Wait for new ideas</strong> appears while the next card is prepared. Cards you save to Ideas or confirm in Decisions also leave the deck. Luna uses High for saved ideas and retries, and xhigh for new ideas, at Standard rates.</li>
            <li>When your partner acts on the same Date Card, the first change the server accepts wins. If the card was skipped, you can use the back arrow to revisit it.</li>
            <li><strong>Plan size</strong> shows the sizes that fit an idea. A quick activity at home usually has one size. An event can fit several sizes depending on the venue, travel and preparation. Ask AI Chat for a small, medium or large date. <strong>Plan together</strong> adjusts to the plan you choose, from one local activity to a full trip itinerary. For a large plan, edit the duration when you need a date range.</li>
            <li>Automatic date suggestions check both calendars and your saved Decisions. Small plans favour the next two weeks, medium plans favour two to six weeks, and large plans favour one to two months with consecutive free days. Suggestions avoid booked days and a third date in any seven-day period. If you choose <strong>Leave date open</strong>, Decisions can suggest dates for an undated large plan once you both update your calendars.</li>
            <li>For a multi-day suggestion, select the date field to choose the start and end, or change the duration next to it. Confirm a date in AI Chat to update a matching plan. Use <strong>Edit</strong> or <strong>Delete</strong> in <strong>Decisions</strong>.</li>
            <li>When a reply in <strong>Plan together</strong> is ready, choose <strong>Finish planning</strong> to save that version. Reopen it with <strong>View the plan</strong> in Decisions. Continue the conversation in <strong>Plan together</strong> and use <strong>Update saved plan</strong> to replace the saved version with a revised reply.</li>
          </ul>
          <p>Date Organiser has no daily AI request quota for chat or research. If your existing space still shows the old research limit, open <a href="/setup">Setup</a> for the one-time Supabase update.</p>
        </div>
      </section>

      <section aria-labelledby="openai-provider-heading">
        <h2 id="openai-provider-heading">4. Create a workload identity provider</h2>
        <div className="setup-guide-body">
          <p>Keep Date Organiser’s <a href="/setup">Setup</a> page open. Find <strong>OpenAI federation details</strong> and copy the values shown there.</p>
          <p>In the API Platform, open <a href="https://platform.openai.com/settings/organization/security/workload-identity-provider" target="_blank" rel="noreferrer">Organization Settings → Security → Workload Identity Provider</a> and choose <strong>Create identity provider</strong>.</p>
          <dl className="setup-guide-url-example">
            <dt><strong>Name</strong></dt><dd>Enter <code>Date Organiser</code>.</dd>
            <dt><strong>Provider type</strong></dt><dd>Choose <code>OIDC</code>.</dd>
            <dt><strong>OIDC Issuer URL</strong></dt><dd>Copy <strong>Issuer</strong> from Date Organiser.</dd>
            <dt><strong>Audience</strong></dt><dd>Copy <strong>Audience</strong> from Date Organiser.</dd>
          </dl>
          <p>Create the provider. You will copy its ID in a later step.</p>
        </div>
      </section>

      <section aria-labelledby="openai-account-heading">
        <h2 id="openai-account-heading">5. Create the project mapping</h2>
        <div className="setup-guide-body">
          <p>Open the <a href="https://platform.openai.com/settings/organization/security/workload-identity-provider" target="_blank" rel="noreferrer">Workload Identity Provider list</a> and click the name of the provider you created, such as <strong>Date Organiser</strong>. When the heading says <strong>Workload Identity Provider / Date Organiser</strong>, select <strong>Create mapping</strong>.</p>
          <dl className="setup-guide-url-example">
            <dt><strong>Name</strong></dt><dd>Give the mapping a name you will recognise, such as <code>date-organiser-space</code>.</dd>
            <dt><strong>Key</strong></dt><dd>Enter <code>sub</code>.</dd>
            <dt><strong>Value</strong></dt><dd>In Date Organiser <strong>Setup → OpenAI federation details</strong>, copy the full <strong>Mapping Value (Subject)</strong>, including <code>date-organiser:</code>. Paste it into the <strong>Value</strong> box next to <code>sub</code>.</dd>
            <dt><strong>Description</strong></dt><dd>This is optional. For example, you can enter <code>Date Organiser access</code>.</dd>
            <dt><strong>Project</strong></dt><dd>Select the same API project you chose in step 1 and prepared in step 3.</dd>
            <dt><strong>Service account</strong></dt><dd>Keep <strong>Create a new service account in this project</strong> checked and enter a name such as <code>date-organiser</code>. If you already have a dedicated account in that project, clear the checkbox and select the account.</dd>
            <dt><strong>Permissions</strong></dt><dd>Choose <strong>Restricted</strong> and set <strong>Model capabilities</strong> to <strong>Request</strong> for the Responses API. If your organization restricts service account roles, the account needs permission to create, retrieve and delete Responses.</dd>
          </dl>
          <p>Select <strong>Create</strong>. The mapping lets this Date Organiser space use the service account in the project you chose.</p>
          <p>OpenAI’s <a href="https://developers.openai.com/api/docs/guides/workload-identity-federation" target="_blank" rel="noreferrer">workload identity federation guide<ExternalLink size={11} aria-hidden="true" /></a> explains the provider and service account setup.</p>
        </div>
      </section>

      <section aria-labelledby="openai-finish-heading">
        <h2 id="openai-finish-heading">6. Copy both IDs and save the connection</h2>
        <div className="setup-guide-body">
          <dl className="setup-guide-url-example">
            <dt><strong>Identity provider ID</strong></dt>
            <dd>In the OpenAI <strong>Workload Identity Provider</strong> list, click your provider. In your browser’s address bar, copy the part after the last slash. It starts with <code>idp_</code>.</dd>
            <dt><strong>Service account ID</strong></dt>
            <dd>In OpenAI, switch to the same project you selected in the mapping. Open <strong>Settings → Members → Service accounts</strong>. Click the service account you created, such as <code>date-organiser</code>. Copy the value labelled <strong>User ID</strong>, typically starting with <code>user-</code>.</dd>
          </dl>
          <p>Return to Date Organiser <a href="/setup">Setup</a> as the owner. Paste both IDs into their matching fields, then select <strong>Save OpenAI connection</strong>.</p>
          <p>When Setup says your space is ready, select <strong>Open Date Organiser</strong>. A message in <strong>AI Chat</strong> checks the model connection and counts as paid API usage.</p>
        </div>
      </section>

      <a className="primary-button setup-primary" href="/setup">Back to Setup</a>
    </article>
  </main>;
}
