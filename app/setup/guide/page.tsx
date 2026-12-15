import { ArrowLeft, ArrowUpRight, ExternalLink } from 'lucide-react';
import { CopySetupSql } from './copy-setup-sql';

const exampleProjectRef = 'abcdefghijklmnopqrst';

const steps = [
  {
    number: '1',
    title: 'Create your Supabase project',
    body: <>Create a new project in your own <a href="https://supabase.com/dashboard" target="_blank" rel="noreferrer">Supabase dashboard <ExternalLink size={12}/></a>. Choose a strong database password and keep it somewhere safe.</>,
  },
  {
    number: '2',
    title: 'Turn off public sign-ups',
    body: <>In the project, open <strong>Authentication → Sign In / Providers</strong>. Turn off <strong>Allow new users to sign up</strong> and keep email sign-in enabled. Date Organiser creates accounts through its private setup and invite flows. See Supabase’s <a href="https://supabase.com/docs/guides/auth/general-configuration" target="_blank" rel="noreferrer">general authentication settings <ExternalLink size={12}/></a>.</>,
  },
  {
    number: '3',
    title: 'Create the Date Organiser tables',
    body: <>Click <strong>Copy setup SQL</strong>. In your new Supabase project, open <strong>SQL Editor → New query</strong>, paste the full SQL text and click <strong>Run</strong> once. When it succeeds, return to Setup. For an older Date Organiser database, use the partner pairing migration described in the repository setup guide. <a href="https://supabase.com/docs/guides/database/functions" target="_blank" rel="noreferrer">Supabase SQL Editor instructions <ExternalLink size={12}/></a></>,
  },
  {
    number: '4',
    title: 'Connect the project',
    body: <>
      <h3 id="project-url">Supabase project URL</h3>
      This is the address Date Organiser uses to connect to your Supabase project.
      <ol>
        <li>Open your new project in the <a href="https://supabase.com/dashboard" target="_blank" rel="noreferrer">Supabase dashboard <ExternalLink size={12}/></a>.</li>
        <li>At the top of the project page, click <strong>Connect → App Frameworks</strong>. Select <strong>Next.js</strong> if asked for a framework.</li>
        <li>Copy the value after <code>NEXT_PUBLIC_SUPABASE_URL=</code> into <strong>Supabase project URL</strong> on the Setup form. <a href="https://supabase.com/library/docs/nextjs/client" target="_blank" rel="noreferrer">Supabase Connect instructions <ExternalLink size={12}/></a></li>
      </ol>
      <div className="setup-guide-url-example">
        <strong>Example using a sample project ID</strong>
        <dl>
          <dt>Address in the Supabase dashboard</dt>
          <dd><code>https://supabase.com/dashboard/project/{exampleProjectRef}</code></dd>
          <dt>Project URL to enter in Setup</dt>
          <dd><code>https://{exampleProjectRef}.supabase.co</code></dd>
        </dl>
        Use the ID from the address of your own project. <a href="https://supabase.com/kb/troubleshooting/nxdomain-error-connecting-to-a-supabase-project" target="_blank" rel="noreferrer">Find your project ID <ExternalLink size={12}/></a>
      </div>
      <h3>Other Setup fields</h3>
      <ul>
        <li><strong>Supabase publishable key.</strong> In <strong>Settings → API Keys</strong>, copy the publishable key that starts with <code>sb_publishable_</code>.</li>
        <li><strong>Supabase secret key.</strong> On the same page, copy the secret key that starts with <code>sb_secret_</code>. <a href="https://supabase.com/docs/guides/getting-started/api-keys" target="_blank" rel="noreferrer">Supabase API keys guide <ExternalLink size={12}/></a></li>
        <li><strong>Installation access code.</strong> Use the code provided by the host. If you host the site yourself, use the value of <code>DATE_ORGANISER_SETUP_TOKEN</code>.</li>
        <li><strong>OpenAI API key (optional).</strong> Select an OpenAI project and create a key. <a href="https://platform.openai.com/api-keys" target="_blank" rel="noreferrer">OpenAI API keys <ExternalLink size={12}/></a></li>
      </ul>
    </>,
  },
  {
    number: '5',
    title: 'Create your owner account',
    body: <>Enter your name and email, then click <strong>Set up Date Organiser</strong>. Choose your password on the next screen. To pair with your partner, open <strong>Settings → Invite partner</strong> and share the code you generate.</>,
  },
];

export default function SetupGuidePage() {
  return <main className="login-shell setup-shell setup-guide-shell">
    <article className="setup-card setup-guide-card">
      <header className="setup-brand">
        <span className="brand-mark">d.</span>
        <span>Date Organiser</span>
      </header>
      <p className="login-overline setup-overline">PRIVATE INSTALLATION</p>
      <h1 className="setup-heading">Setup guide</h1>
      <p className="setup-lead">Prepare your own Supabase project, then connect it to this Date Organiser site.</p>

      <ol className="setup-guide-steps" role="list">
        {steps.map(step => <li className="setup-guide-step" key={step.number}>
          <span className="setup-step-number" aria-hidden="true">{step.number}</span>
          <div className="setup-guide-step-copy">
            <h2>{step.title}</h2>
            <div className="setup-guide-body">{step.body}</div>
            {step.number === '3' && <CopySetupSql />}
          </div>
        </li>)}
      </ol>
      <div className="setup-guide-actions">
        <a className="secondary-button setup-guide-back" href="/" aria-label="Back to sign in"><ArrowLeft size={15}/> Back to sign in</a>
        <a className="primary-button setup-primary" href="/setup">Open Setup<ArrowUpRight size={16}/></a>
      </div>
      <p className="setup-guide-note">Keep your secret key and installation access code private. They are entered only in the Setup form.</p>
    </article>
  </main>;
}
