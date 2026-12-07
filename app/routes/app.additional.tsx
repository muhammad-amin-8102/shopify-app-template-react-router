export default function AdditionalPage() {
  return (
    <s-page heading="Milestone status">
      <s-section heading="Database and store management">
        <s-paragraph>
          Store-specific settings, encrypted provider credentials, and
          activity history are available for the authenticated shop. This
          milestone does not modify products, blogs, or storefront content.
        </s-paragraph>
        <s-link href="/app/settings">Open store settings</s-link>
        <s-link href="/app/activity">View activity log</s-link>
      </s-section>
      <s-section slot="aside" heading="Development setup">
        <s-unordered-list>
          <s-list-item>
            <s-link
              href="https://shopify.dev/docs/apps/build/scaffold-app"
              target="_blank"
            >
              Shopify app scaffolding guide
            </s-link>
          </s-list-item>
        </s-unordered-list>
      </s-section>
    </s-page>
  );
}
