// services/deposit.service.js
import axios from "axios";
import { getToken } from "./auth.service.js";
import https from "https";
import logger from "../lib/logger.js";
import { normalizeDepositAssets } from "../utils/depositAssets.js";

const VIXA_API_BASE = process.env.VIXA_API_BASE || "https://api.usevixa.com/api/v1";

const httpsAgent = new https.Agent({
  keepAlive: true,
  timeout: 30000, // socket timeout
});

/**
 * Step 1 of a deposit: the quote. POST /payment/crypto/deposit/initiate
 * WITHOUT a pin creates the deposit and returns YellowCard's real quote:
 *   data: { intentId, expiresAtUtc, amountToPayLocal, localCurrency,
 *     estimatedNetCryptoAmount, coin, chain,
 *     feeBreakdown: { providerRate, fees: [{ code, label, amount, currency,
 *       amountLocal }], totalFeesLocal, youReceive, coin } }
 * Bank details are always null here; they come from authorizeDeposit.
 *
 * Never send the PIN here: initiate with a PIN skips the quote and returns
 * bank details at once (kept by the backend only for the old bot).
 *
 * idempotencyKey: a new GUID for every new quote. Re-sending the same key
 * with a different amount, coin or channel is a 409.
 */
export async function quoteDeposit({
  currency,
  amountLocal,
  channelId,
  coin,
  chain,
  idempotencyKey,
}) {
  try {
    const token = getToken();
    if (!token) throw new Error("Missing auth token for deposit");

    const payload = {
      currency,
      amountLocal,
      channelId,
      coin,
      chain,
      idempotencyKey,
      channel: "whatsapp",
    };
    console.log("quoteDeposit payload:", payload);

    const res = await axios.post(
      `${VIXA_API_BASE}/payment/crypto/deposit/initiate`,
      payload,
      {
        httpsAgent,
        timeout: 30000,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
      }
    );

    console.log("quoteDeposit RESPONSE:", JSON.stringify(res.data));
    return { success: true, data: res.data };
  } catch (err) {
    const status = err?.response?.status ?? null;
    console.error("quoteDeposit ERROR:", status, err?.response?.data || err?.message);
    return { success: false, status, error: err?.response?.data || err?.message };
  }
}

/**
 * Step 2 of a deposit: the PIN. POST /payment/crypto/deposits/{intentId}/authorize
 * Body: { pin }. Returns the same data as the quote, now with bankName,
 * accountNumber, accountName and reference filled in.
 *
 * Refusals (per the backend guide):
 *   400 "Invalid PIN." / errors.pin            -> ask for the PIN again
 *   400 "This quote has expired. ..."          -> new quote, new key
 *   404 "Deposit not found."                   -> start the deposit again
 */
export async function authorizeDeposit({ intentId, pin }) {
  try {
    const token = getToken();
    if (!token) throw new Error("Missing auth token for deposit");

    // Never log the PIN.
    console.log("authorizeDeposit intentId:", intentId);

    const res = await axios.post(
      `${VIXA_API_BASE}/payment/crypto/deposits/${encodeURIComponent(intentId)}/authorize`,
      { pin },
      {
        httpsAgent,
        timeout: 30000,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
      }
    );

    console.log("authorizeDeposit RESPONSE: intentId", res.data?.data?.intentId);
    return { success: true, data: res.data };
  } catch (err) {
    const status = err?.response?.status ?? null;
    console.error("authorizeDeposit ERROR:", status, err?.response?.data || err?.message);
    return { success: false, status, error: err?.response?.data || err?.message };
  }
}

/**
 * GET /payment/crypto/deposits/assets[?coin=]
 * The live response is a flat list of coin + chain rows with NGN limits,
 * not the nested shape Swagger documents; normalizeDepositAssets handles
 * both (see utils/depositAssets.js).
 *
 * Without `coin` it lists every depositable coin; with `coin` it narrows to
 * that coin's chains. Short timeout: the chain lookup runs inside a WhatsApp
 * Flow data_exchange, which Meta abandons after ~10s.
 *
 * @returns {{ success: boolean, assets: Array<{ coin: string, iconUrl?: string, chains: object[] }>, error?: any }}
 */
export async function getDepositAssets({ coin } = {}) {
  try {
    const token = getToken();
    // Same call as the backend's own example: no paging params. (PageLimit
    // is passed straight to the provider, which may reject large values.)
    const params = coin ? { coin } : {};

    const res = await axios.get(`${VIXA_API_BASE}/payment/crypto/deposits/assets`, {
      httpsAgent,
      timeout: 8000,
      params,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        Accept: "text/plain",
      },
    });

    const assets = normalizeDepositAssets(res.data);
    if (!assets) {
      const body = JSON.stringify(res.data)?.slice(0, 400);
      console.error("getDepositAssets: no asset list. Body:", body);
      logger.error?.("deposit assets: no list", { coin: coin || null, status: res.status, body });
      return { success: false, assets: [], error: res.data?.message || "No asset list" };
    }

    return { success: true, assets };
  } catch (err) {
    const status = err?.response?.status ?? null;
    const body = JSON.stringify(err?.response?.data ?? err?.message)?.slice(0, 400);
    console.error("getDepositAssets ERROR:", status, body);
    logger.error?.("deposit assets: request failed", { coin: coin || null, status, body });
    return { success: false, assets: [], error: err?.response?.data || err?.message };
  }
}
