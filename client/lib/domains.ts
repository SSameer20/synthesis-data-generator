import type { IconName } from "@/components/icons";
import type { Domain } from "./api";
import type { Text } from "./translate";

interface DomainInfo {
  name: Text;
  icon: IconName;
  title: Text;
  /** A few sample rows drawn on the card, as the first starter would produce them. */
  preview: { file: string; badge: Text; rows: { value: string; status: string; tone: "good" | "warn" | "bad" }[] };
  /** Ready requests for the message box. */
  starters: { label: Text; prompt: Text }[];
}

/** Shown as cards on the start page; the server recognizes the same domains in generated data. */
export const DOMAINS: Record<Exclude<Domain, "general">, DomainInfo> = {
  healthcare: {
    name: "Healthcare",
    icon: "health",
    title: "Patient visits and claims",
    preview: {
      file: "appointments.csv",
      badge: "1,000 appointments",
      rows: [
        { value: "Checkup", status: "done", tone: "good" },
        { value: "Surgery", status: "booked", tone: "warn" },
        { value: "X-ray", status: "no_show", tone: "bad" },
      ],
    },
    starters: [
      { label: "Clinic visits", prompt: "Clinic with 300 patients, 20 doctors with specialties, and 1,000 appointments with a status and a visit reason" },
      { label: "Hospital records", prompt: "Hospital with 1,000 patients, departments, physicians, admissions with diagnosis and severity, and prescriptions" },
      { label: "Claims", prompt: "Health insurance data: 500 patients, their insurers and policies, and 2,000 medical claims with billed amount, paid amount and claim status" },
    ],
  },
  finance: {
    name: "Finance",
    icon: "bank",
    title: "Accounts and transactions",
    preview: {
      file: "transactions.csv",
      badge: "5,000 transactions",
      rows: [
        { value: "1,240.00", status: "settled", tone: "good" },
        { value: "86.50", status: "pending", tone: "warn" },
        { value: "4,975.20", status: "declined", tone: "bad" },
      ],
    },
    starters: [
      { label: "Retail banking", prompt: "Retail bank with 500 customers, their accounts with type and balance, and 5,000 transactions with amount, type and status" },
      { label: "Card fraud", prompt: "Card payments: 500 cardholders, cards, merchants with category, and 10,000 transactions with a fraud flag that is true for few rows" },
      { label: "Loan portfolio", prompt: "Loan portfolio with 400 borrowers, loans with principal, interest rate, term and status, and monthly repayments" },
    ],
  },
  ecommerce: {
    name: "E-commerce",
    icon: "cart",
    title: "Orders, stock and returns",
    preview: {
      file: "orders.csv",
      badge: "1,000 customers",
      rows: [
        { value: "Desk lamp", status: "delivered", tone: "good" },
        { value: "Backpack", status: "shipped", tone: "warn" },
        { value: "Jacket", status: "returned", tone: "bad" },
      ],
    },
    starters: [
      { label: "Online shop", prompt: "Online shop with 1,000 customers, 100 products, orders, order items and product reviews" },
      { label: "Inventory", prompt: "Warehouse inventory: 5 warehouses, 300 products with category and price, stock levels and 2,000 stock movements" },
      { label: "Orders and returns", prompt: "Store with 800 customers, 3,000 orders with payment method and status, shipments, and returns with a reason" },
    ],
  },
  saas: {
    name: "SaaS",
    icon: "layers",
    title: "Subscriptions and usage",
    preview: {
      file: "subscriptions.csv",
      badge: "500 users",
      rows: [
        { value: "Team", status: "active", tone: "good" },
        { value: "Starter", status: "trialing", tone: "warn" },
        { value: "Business", status: "canceled", tone: "bad" },
      ],
    },
    starters: [
      { label: "Subscriptions", prompt: "SaaS app with 500 users, 4 plans, their subscriptions with status, and payments" },
      { label: "Multi-tenant", prompt: "Multi-tenant SaaS with 100 organizations, 1,000 users, memberships with roles, and projects" },
      { label: "Product usage", prompt: "SaaS usage data: 200 organizations, their users, 10 features, and 10,000 usage events with a timestamp and duration" },
    ],
  },
};

export const domainInfo = (domain: Domain): { name: Text; icon: IconName } => (domain === "general" ? { name: "General data", icon: "data" } : DOMAINS[domain]);
