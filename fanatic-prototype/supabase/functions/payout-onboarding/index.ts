// Creator-only. Onboards the creator as a Razorpay Route linked account.
// Actions: "start" (create/continue onboarding) and "refresh" (re-read activation status).
// PAN and full bank account numbers are forwarded to Razorpay and never stored or logged.
import { adminClient, HttpError, isEmail, requireUser, respond, serve, str } from "../_shared/http.ts";
import { mapActivationStatus, razorpay, RazorpayError } from "../_shared/razorpay.ts";

const BUSINESS_TYPES = ["individual", "proprietorship", "partnership", "private_limited", "public_limited", "llp", "trust", "society", "ngo"];
const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const STATES = /^[A-Za-z .&-]{2,40}$/;

function publicView(row: Record<string, unknown> | null) {
  if (!row) return { status: "not_started" };
  return {
    status: row.status,
    requirements: row.requirements ?? [],
    legalName: row.legal_name,
    bankAccountLast4: row.bank_account_last4,
    bankIfsc: row.bank_ifsc,
    activatedAt: row.activated_at,
  };
}

function providerError(error: unknown, step: string): never {
  if (error instanceof RazorpayError && error.status < 500) {
    const field = error.field ? ` (${error.field})` : "";
    throw new HttpError(400, `Razorpay could not ${step}: ${error.message}${field}`);
  }
  throw new HttpError(502, "Razorpay did not respond. Your progress is saved; try again in a few minutes.");
}

serve(async (request, body) => {
  const { user } = await requireUser(request);
  const admin = adminClient();
  const { data: existing } = await admin.from("creator_payout_accounts").select("*").eq("creator_id", user.id).maybeSingle();
  const action = body.action === "refresh" ? "refresh" : "start";

  if (action === "refresh") {
    if (!existing?.razorpay_account_id || !existing.razorpay_product_id) return respond(200, publicView(existing));
    let product: Record<string, unknown>;
    try {
      product = await razorpay("GET", `/v2/accounts/${existing.razorpay_account_id}/products/${existing.razorpay_product_id}`);
    } catch (error) {
      providerError(error, "load your payout status");
    }
    const status = mapActivationStatus(product.activation_status);
    const { data: updated } = await admin.from("creator_payout_accounts").update({
      status,
      requirements: Array.isArray(product.requirements) ? product.requirements : [],
      activated_at: status === "activated" ? existing.activated_at ?? new Date().toISOString() : null,
    }).eq("creator_id", user.id).select("*").single();
    return respond(200, publicView(updated));
  }

  if (body.acceptTerms !== true) throw new HttpError(400, "Accept Razorpay's terms to set up payouts.");
  const legalName = str(body.legalName, 120);
  const businessType = str(body.businessType, 30);
  const email = str(body.email, 254).toLowerCase() || (user.email ?? "");
  const phone = str(body.phone, 16).replace(/[\s-]/g, "");
  const pan = str(body.pan, 10).toUpperCase();
  const address = (body.address ?? {}) as Record<string, unknown>;
  const street1 = str(address.street1, 100);
  const street2 = str(address.street2, 100);
  const city = str(address.city, 40);
  const state = str(address.state, 40);
  const postalCode = str(address.postalCode, 6);
  const bank = (body.bank ?? {}) as Record<string, unknown>;
  const accountNumber = str(bank.accountNumber, 20).replace(/\s/g, "");
  const ifsc = str(bank.ifsc, 11).toUpperCase();
  const beneficiaryName = str(bank.beneficiaryName, 120) || legalName;

  if (legalName.length < 2) throw new HttpError(400, "Enter your legal name as on PAN.");
  if (!BUSINESS_TYPES.includes(businessType)) throw new HttpError(400, "Choose a business type.");
  if (!isEmail(email)) throw new HttpError(400, "Enter a valid email address.");
  if (!/^\+?[0-9]{10,15}$/.test(phone)) throw new HttpError(400, "Enter a valid phone number.");
  if (!PAN.test(pan)) throw new HttpError(400, "Enter a valid PAN, such as ABCDE1234F.");
  if (!street1 || !city || !STATES.test(state) || !/^[1-9][0-9]{5}$/.test(postalCode)) throw new HttpError(400, "Enter your full address with a 6-digit PIN code.");
  if (!/^[0-9]{9,18}$/.test(accountNumber)) throw new HttpError(400, "Enter a valid bank account number.");
  if (!IFSC.test(ifsc)) throw new HttpError(400, "Enter a valid IFSC, such as HDFC0001234.");

  let row = existing;
  if (!row) {
    const { data, error } = await admin.from("creator_payout_accounts").insert({ creator_id: user.id, legal_name: legalName, business_type: businessType }).select("*").single();
    if (error) throw new HttpError(500, "Could not start payout setup.");
    row = data;
  }
  const save = async (patch: Record<string, unknown>) => {
    const { data, error } = await admin.from("creator_payout_accounts").update(patch).eq("creator_id", user.id).select("*").single();
    if (error) throw new HttpError(500, "Could not save payout progress.");
    row = data;
  };

  // Step 1: linked account. Each step is skipped once its id is saved, so retries resume.
  if (!row.razorpay_account_id) {
    let account: { id: string };
    try {
      account = await razorpay("POST", "/v2/accounts", {
        email,
        phone,
        type: "route",
        reference_id: user.id.replace(/-/g, "").slice(0, 20),
        legal_business_name: legalName,
        business_type: businessType,
        contact_name: legalName,
        profile: {
          category: Deno.env.get("RAZORPAY_LA_CATEGORY") ?? "education",
          subcategory: Deno.env.get("RAZORPAY_LA_SUBCATEGORY") ?? "elearning",
          addresses: { registered: { street1, street2: street2 || street1, city, state: state.toUpperCase(), postal_code: postalCode, country: "IN" } },
        },
        ...(businessType === "individual" ? {} : { legal_info: { pan } }),
      });
    } catch (error) {
      providerError(error, "create your payout account");
    }
    await save({ razorpay_account_id: account.id, status: "created", legal_name: legalName, business_type: businessType });
  }

  // Step 2: stakeholder (the person behind the account; PAN for KYC).
  if (!row.razorpay_stakeholder_id) {
    let stakeholder: { id: string };
    try {
      stakeholder = await razorpay("POST", `/v2/accounts/${row.razorpay_account_id}/stakeholders`, {
        name: legalName,
        email,
        kyc: { pan },
      });
    } catch (error) {
      providerError(error, "add your KYC details");
    }
    await save({ razorpay_stakeholder_id: stakeholder.id });
  }

  // Step 3: request the Route product.
  if (!row.razorpay_product_id) {
    let product: { id: string };
    try {
      product = await razorpay("POST", `/v2/accounts/${row.razorpay_account_id}/products`, { product_name: "route", tnc_accepted: true });
    } catch (error) {
      providerError(error, "enable payouts");
    }
    await save({ razorpay_product_id: product.id });
  }

  // Step 4: settlement bank account. Re-sent on every "start" so creators can fix a rejected account.
  let configured: Record<string, unknown>;
  try {
    configured = await razorpay("PATCH", `/v2/accounts/${row.razorpay_account_id}/products/${row.razorpay_product_id}`, {
      settlements: { account_number: accountNumber, ifsc_code: ifsc, beneficiary_name: beneficiaryName },
      tnc_accepted: true,
    });
  } catch (error) {
    providerError(error, "save your bank account");
  }
  const status = mapActivationStatus(configured.activation_status);
  await save({
    status,
    requirements: Array.isArray(configured.requirements) ? configured.requirements : [],
    bank_account_last4: accountNumber.slice(-4),
    bank_ifsc: ifsc,
    activated_at: status === "activated" ? new Date().toISOString() : null,
  });
  return respond(200, publicView(row));
});
