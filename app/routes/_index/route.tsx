import type { LoaderFunctionArgs } from "react-router";
import { redirect, Form, useLoaderData } from "react-router";

import { login } from "../../shopify.server";

import styles from "./styles.module.css";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const url = new URL(request.url);

  if (url.searchParams.get("shop")) {
    throw redirect(`/app?${url.searchParams.toString()}`);
  }

  return { showForm: Boolean(login) };
};

export default function App() {
  const { showForm } = useLoaderData<typeof loader>();

  return (
    <div className={styles.index}>
      <div className={styles.content}>
        <h1 className={styles.heading}>Shopify SEO Console</h1>
        <p className={styles.text}>
          Manage your store&apos;s SEO from Shopify Admin. The app foundation is
          being built in verified milestones.
        </p>
        {showForm && (
          <Form className={styles.form} method="post" action="/auth/login">
            <label className={styles.label}>
              <span>Shop domain</span>
              <input className={styles.input} type="text" name="shop" />
              <span>e.g: my-shop-domain.myshopify.com</span>
            </label>
            <button className={styles.button} type="submit">
              Log in
            </button>
          </Form>
        )}
        <ul className={styles.list}>
          <li>
            <strong>Embedded Shopify app</strong>. Use the application without
            leaving Shopify Admin.
          </li>
          <li>
            <strong>Real data only</strong>. The dashboard will not show
            fabricated SEO metrics.
          </li>
          <li>
            <strong>Safe by default</strong>. This foundation does not modify
            storefront content.
          </li>
        </ul>
      </div>
    </div>
  );
}
