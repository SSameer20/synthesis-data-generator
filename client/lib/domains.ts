import type { StaticImageData } from "next/image";
import ecommerce from "@/assets/domains/ecommerce.jpg";
import finance from "@/assets/domains/finance.jpg";
import healthcare from "@/assets/domains/healthcare.jpg";
import saas from "@/assets/domains/saas.jpg";
import type { IconName } from "@/components/icons";
import type { Domain } from "./api";
import type { Text } from "./translate";

interface DomainInfo {
  name: Text;
  icon: IconName;
  title: Text;
  image: StaticImageData;
  /** Ready request for the message box. */
  prompt: Text;
}

/** Shown as cards on the start page; the server recognizes the same domains in generated data. */
export const DOMAINS: Record<Exclude<Domain, "general">, DomainInfo> = {
  healthcare: {
    name: "Healthcare",
    icon: "health",
    title: "Patient visits and claims",
    image: healthcare,
    prompt: "Clinic with 300 patients, 20 doctors with specialties, and 1,000 appointments with a status and a visit reason",
  },
  finance: {
    name: "Finance",
    icon: "bank",
    title: "Accounts and transactions",
    image: finance,
    prompt: "Retail bank with 500 customers, their accounts with type and balance, and 5,000 transactions with amount, type and status",
  },
  ecommerce: {
    name: "E-commerce",
    icon: "cart",
    title: "Orders, stock and returns",
    image: ecommerce,
    prompt: "Online shop with 1,000 customers, 100 products, orders, order items and product reviews",
  },
  saas: {
    name: "SaaS",
    icon: "layers",
    title: "Subscriptions and usage",
    image: saas,
    prompt: "SaaS app with 500 users, 4 plans, their subscriptions with status, and payments",
  },
};

export const domainInfo = (domain: Domain): { name: Text; icon: IconName } => (domain === "general" ? { name: "General data", icon: "data" } : DOMAINS[domain]);
