// Privacy Policy — plain-language, GripTrack-specific.
// Reviewed drafts, not legal advice; get counsel review before major scale.
import LegalLayout from "./LegalLayout";

const PrivacyPage = () => (
  <LegalLayout title="Privacy Policy" updated="December 21, 2026">
    <p>
      GripTrack ("we", "us") is equipment inventory software for film and
      television crews, available at griptrack.app and as a mobile app. This
      policy explains what information we collect, why, and what rights you
      have over it. The short version: we collect what the product needs to
      work, we don't sell your data, and you can delete your account —
      and everything in it — yourself, at any time, from inside the app.
    </p>

    <h2>What we collect</h2>
    <ul>
      <li>
        <strong>Account information.</strong> Your email address, name, and
        password (stored as a hash — we never see your password), plus your
        role and organization membership.
      </li>
      <li>
        <strong>Inventory data you enter.</strong> Equipment items, locations,
        quantities, movement history, requests, and team structure. This data
        belongs to your organization.
      </li>
      <li>
        <strong>Supplier layouts.</strong> If you save how a supplier&apos;s rental
        PDFs are laid out, we keep that layout for your organization: column
        positions, column-heading words, and which lines to skip. A layout never
        contains your items, quantities, or prices.
      </li>
      <li>
        <strong>Diagnostics.</strong> If the app crashes or errors, we collect
        technical details (browser/device type, the error, and a session
        replay of the interface interactions that led to it) through Sentry so
        we can fix bugs. Replay collection masks typed text by default.
      </li>
      <li>
        <strong>Basic usage analytics.</strong> Anonymous page-view metrics
        (via Vercel Analytics) that don't identify you individually.
      </li>
      <li>
        <strong>Billing details.</strong> If you subscribe to a paid plan,
        payment is handled by Stripe. We never see or store your card number —
        only your subscription status and plan.
      </li>
    </ul>

    <h2>What we use it for</h2>
    <ul>
      <li>Providing the service: accounts, sync, team access, notifications.</li>
      <li>Transactional email (invites, password resets) — never marketing without consent.</li>
      <li>Fixing bugs and improving reliability.</li>
      <li>Processing subscription payments.</li>
    </ul>
    <p>
      We do <strong>not</strong> sell your personal information, and we do not
      share it with third parties except the service providers below, who
      process it on our behalf.
    </p>

    <h2>Who processes your data</h2>
    <ul>
      <li><strong>Supabase</strong> — database and authentication (hosted in the United States, AWS us-west-2).</li>
      <li><strong>Vercel</strong> — web hosting and anonymous analytics.</li>
      <li><strong>Sentry</strong> — error tracking and session replay (US region).</li>
      <li><strong>Resend</strong> — transactional email delivery.</li>
      <li><strong>Stripe</strong> — payment processing.</li>
      <li><strong>Google Workspace</strong> — support email.</li>
      <li>
        <strong>Anthropic</strong> — suggests the column layout of a supplier&apos;s
        rental PDF, only when you choose &ldquo;Set up this layout for me&rdquo;
        (see PDF imports below).
      </li>
    </ul>
    <p>
      Your data is stored and processed in the <strong>United States</strong>.
      If you are in Canada, the EU, or elsewhere, you consent to this transfer
      by using the service; each provider maintains industry-standard
      safeguards and data-processing agreements.
    </p>

    <h2>The mobile app</h2>
    <p>
      The mobile app stores a copy of your organization's inventory on your
      device (so it works offline) and your login token in your device's
      secure storage. It does not access your camera, photos, contacts, or
      your device&apos;s location services (GPS). CSV files are read on your
      device.
    </p>

    <h2 id="beta-usage">Beta usage information</h2>
    <p>
      While GripTrack is in beta, the website and the mobile app keep a record
      of how the app is used, so we can find problems and see what needs work.
    </p>
    <ul>
      <li>
        <strong>What is recorded.</strong> When you open the app, which screens
        you open, the kind of action you take (for example &ldquo;added an
        item&rdquo; or &ldquo;exported a CSV&rdquo;), error messages you are
        shown, your device type and app version, and your approximate location
        (town and region).
      </li>
      <li>
        <strong>What is not recorded.</strong> Your item names, quantities,
        searches, or anything you type. A record says that an item was edited,
        not which item or what changed.
      </li>
      <li>
        <strong>Approximate location.</strong> Worked out from your internet
        address by our web host. We keep the town and region, not the address,
        and the app never uses your device&apos;s location services.
      </li>
      <li>
        <strong>Who can see it.</strong> Only GripTrack&apos;s developer. Other
        people in your organization cannot.
      </li>
      <li>
        <strong>How long.</strong> Each record is deleted after 90 days, and
        the recording ends when the beta does.
      </li>
    </ul>

    <h2>PDF imports</h2>
    <p>
      On the web, rental PDFs are read in your browser and never uploaded. In
      the mobile app, the PDF is sent to our server to read its line items and
      is not stored.
    </p>
    <p>
      When GripTrack doesn&apos;t yet know a supplier&apos;s layout, you can teach it
      yourself or choose <strong>&ldquo;Set up this layout for me&rdquo;</strong>.
      Only if you choose that option, the text of the first two pages of that
      PDF (not the file itself) is sent to Anthropic, an outside service, which
      suggests where the columns are. Anthropic does not use this text to train
      its models and deletes it within 30 days, unless it must keep it longer
      for a safety investigation or by law. You check the result before the
      layout is saved, and every item you
      import still comes from the PDF itself.
    </p>

    <h2>Your rights</h2>
    <ul>
      <li>
        <strong>Deletion:</strong> delete your account in-app (Settings →
        Delete account on the web; Profile → Delete account on mobile).
        If you own an organization, this permanently deletes the organization
        and all of its data. Deletion is immediate and irreversible.
      </li>
      <li>
        <strong>Access &amp; correction:</strong> you can view and edit your
        profile in-app; for a copy of your data or corrections you can't make
        yourself, email us.
      </li>
      <li>
        <strong>Complaints:</strong> Canadian users may contact the Office of
        the Privacy Commissioner of Canada; EU users their local supervisory
        authority.
      </li>
    </ul>

    <h2>Retention</h2>
    <p>
      We keep your data while your account is active. When you delete your
      account, it is removed from the live database immediately and ages out
      of encrypted backups within approximately 30 days. Error diagnostics
      age out of Sentry automatically (90 days).
    </p>

    <h2>Cookies &amp; local storage</h2>
    <p>
      We use browser local storage for your login session and interface
      preferences (theme, sidebar state). We don't use advertising or
      cross-site tracking cookies.
    </p>

    <h2>Changes</h2>
    <p>
      If we make material changes to this policy we'll update the date above
      and, for significant changes, notify you by email or in-app.
    </p>

    <h2>Contact</h2>
    <p>
      <a href="mailto:support@griptrack.app">support@griptrack.app</a>
    </p>
  </LegalLayout>
);

export default PrivacyPage;
