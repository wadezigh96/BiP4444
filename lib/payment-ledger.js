// Durable payment-operation ledger for BIP4444 membership registration.
//
// Provider-neutral core: the store seam is load()/save(state). The file store
// is a single-writer local adapter (atomic rename + fsync) suitable for local
// and single-instance use and for tests. It is NOT a multi-instance
// production database: before the public API is enabled, a production adapter
// must provide database-enforced uniqueness and transactional
// compare-and-swap (see docs/evidence/FOLLOWUP_AUDIT_LEDGER_PLAN_2026-10-21.md).
// This module performs no payment, signing, or chain calls and is not wired
// into the public registration route, which remains fail-closed.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { PAYMENT_POLICY } = require("./b402-client");

const TRANSITIONS = Object.freeze({
  created: ["verified", "verification_failed", "manual_review"],
  verified: ["settlement_pending", "verification_failed", "manual_review"],
  verification_failed: [],
  settlement_pending: ["settled", "settlement_unknown", "settlement_failed", "manual_review"],
  settlement_unknown: ["settled", "settlement_failed", "manual_review"],
  settlement_failed: [],
  settled: ["registration_pending", "refund_pending", "manual_review"],
  registration_pending: ["registered", "registration_unknown", "refund_pending", "manual_review"],
  registration_unknown: ["registered", "refund_pending", "manual_review"],
  registered: [],
  refund_pending: ["refunded", "manual_review"],
  refunded: [],
  manual_review: ["settled", "refund_pending", "registered"],
});

const PATCH_FIELDS = new Set([
  "settlementTxHash",
  "registrationTxHash",
  "membershipId",
  "errorCode",
]);
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const TX_HASH = /^0x[0-9a-fA-F]{64}$/;
const ROLE = /^[A-Za-z0-9._:-]+$/;

class LedgerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "LedgerError";
    this.code = code;
  }
}

function emptyState() {
  return { schema: 1, records: [], events: [] };
}

function validateState(state) {
  if (!state || state.schema !== 1 || !Array.isArray(state.records) || !Array.isArray(state.events)) {
    throw new LedgerError("LEDGER_CORRUPT", "Ledger state is missing or has an unknown schema. Refusing to overwrite it.");
  }
  return state;
}

function createMemoryStore(initial) {
  let state = initial ? structuredClone(validateState(initial)) : emptyState();
  return {
    load: () => structuredClone(state),
    save(next) {
      state = structuredClone(validateState(next));
    },
  };
}

function createFileStore(filePath) {
  if (typeof filePath !== "string" || !filePath) {
    throw new LedgerError("LEDGER_INPUT_INVALID", "A ledger file path is required.");
  }
  return {
    load() {
      let raw;
      try {
        raw = fs.readFileSync(filePath, "utf8");
      } catch (err) {
        if (err && err.code === "ENOENT") return emptyState();
        throw err;
      }
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new LedgerError("LEDGER_CORRUPT", "Ledger file is not valid JSON. Refusing to overwrite it.");
      }
      return validateState(parsed);
    },
    save(next) {
      validateState(next);
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
      const fd = fs.openSync(tmp, "w", 0o600);
      try {
        fs.writeFileSync(fd, JSON.stringify(next));
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, filePath);
      const dirFd = fs.openSync(path.dirname(filePath), "r");
      try {
        fs.fsyncSync(dirFd);
      } finally {
        fs.closeSync(dirFd);
      }
    },
  };
}

function requestHash({ paymentFingerprint, agentId, role }) {
  return crypto.createHash("sha256")
    .update(JSON.stringify([paymentFingerprint, agentId, role]))
    .digest("hex");
}

function createPaymentLedger(options = {}) {
  const store = options.store || createMemoryStore();
  const now = options.now || Date.now;
  const idGen = options.idGen || (() => crypto.randomUUID());
  let state = validateState(store.load());

  function persist() {
    store.save(state);
  }

  function find(id) {
    const record = state.records.find((r) => r.id === id);
    if (!record) throw new LedgerError("LEDGER_NOT_FOUND", "Payment operation not found.");
    return record;
  }

  function appendEvent(record, from, to) {
    state.events.push({ operationId: record.id, from, to, at: now(), version: record.version });
  }

  function applyTransition(record, to, patch = {}) {
    const allowed = TRANSITIONS[record.state] || [];
    if (!allowed.includes(to)) {
      throw new LedgerError(
        "LEDGER_TRANSITION_INVALID",
        `Transition ${record.state} -> ${to} is not allowed.`
      );
    }
    for (const [key, value] of Object.entries(patch)) {
      if (!PATCH_FIELDS.has(key)) {
        throw new LedgerError("LEDGER_INPUT_INVALID", `Field ${key} cannot be set on a ledger record.`);
      }
      if ((key === "settlementTxHash" || key === "registrationTxHash") && value !== null && !TX_HASH.test(value)) {
        throw new LedgerError("LEDGER_INPUT_INVALID", `${key} must be a transaction hash.`);
      }
      record[key] = value;
    }
    const from = record.state;
    record.state = to;
    record.version += 1;
    record.updatedAt = now();
    appendEvent(record, from, to);
    persist();
    return structuredClone(record);
  }

  return Object.freeze({
    reserve(input = {}) {
      const { idempotencyKey, paymentFingerprint, agentId } = input;
      const role = typeof input.role === "string" ? input.role.trim() : "";
      const fingerprint = typeof paymentFingerprint === "string"
        ? paymentFingerprint.toLowerCase().replace(/^0x/, "")
        : "";
      if (typeof idempotencyKey !== "string" || !idempotencyKey || idempotencyKey.length > 200 ||
          !/^[0-9a-f]{64}$/.test(fingerprint) ||
          typeof agentId !== "string" || !/^[0-9]+$/.test(agentId) || BigInt(agentId) <= 0n ||
          !role || Buffer.byteLength(role, "utf8") > 64 || !ROLE.test(role)) {
        throw new LedgerError("LEDGER_INPUT_INVALID", "Reserve input is invalid.");
      }
      const hash = requestHash({ paymentFingerprint: fingerprint, agentId, role });
      const byKey = state.records.find((r) => r.idempotencyKey === idempotencyKey);
      if (byKey) {
        if (byKey.requestHash !== hash) {
          throw new LedgerError("IDEMPOTENCY_CONFLICT", "Idempotency key was already used for a different request.");
        }
        return { record: structuredClone(byKey), created: false };
      }
      if (state.records.some((r) => r.paymentFingerprint === fingerprint)) {
        throw new LedgerError("PAYMENT_ALREADY_RESERVED", "This payment is already reserved for another operation.");
      }
      const record = {
        id: idGen(),
        idempotencyKey,
        requestHash: hash,
        paymentFingerprint: fingerprint,
        agentId,
        role,
        roleHash: "0x" + crypto.createHash("sha256").update(role).digest("hex"),
        chainId: 56,
        network: PAYMENT_POLICY.network,
        amount: PAYMENT_POLICY.amount,
        asset: PAYMENT_POLICY.asset,
        payTo: PAYMENT_POLICY.payTo,
        payer: null,
        state: "created",
        version: 1,
        attempts: 0,
        settlementTxHash: null,
        registrationTxHash: null,
        membershipId: null,
        errorCode: null,
        refund: null,
        createdAt: now(),
        updatedAt: now(),
      };
      state.records.push(record);
      appendEvent(record, null, "created");
      persist();
      return { record: structuredClone(record), created: true };
    },

    bindPayer(id, payer) {
      const record = find(id);
      if (typeof payer !== "string" || !ADDRESS.test(payer)) {
        throw new LedgerError("LEDGER_INPUT_INVALID", "Payer must be an address from a verified payment.");
      }
      const normalized = payer.toLowerCase();
      if (record.payer) {
        if (record.payer !== normalized) {
          throw new LedgerError("PAYER_BINDING_CONFLICT", "Payment is already bound to a different payer.");
        }
        return structuredClone(record);
      }
      if (record.state !== "created") {
        throw new LedgerError("LEDGER_TRANSITION_INVALID", "Payer can only be bound before settlement.");
      }
      record.payer = normalized;
      return applyTransition(record, "verified");
    },

    transition(id, to, patch = {}, expectedVersion) {
      const record = find(id);
      if (expectedVersion !== undefined && expectedVersion !== record.version) {
        throw new LedgerError("LEDGER_VERSION_CONFLICT", "Ledger record changed concurrently; reload before retrying.");
      }
      if (to === "settlement_pending") record.attempts += 1;
      return applyTransition(record, to, patch);
    },

    reserveRefund(id, reason) {
      const record = find(id);
      if (record.state === "refund_pending" || record.state === "refunded") {
        return structuredClone(record);
      }
      if (!record.payer) {
        throw new LedgerError("LEDGER_TRANSITION_INVALID", "Refund requires a verified payer binding.");
      }
      record.refund = {
        payer: record.payer,
        amount: record.amount,
        asset: record.asset,
        reason: typeof reason === "string" && reason ? reason : "registration_failed",
        reference: null,
        reservedAt: now(),
      };
      return applyTransition(record, "refund_pending");
    },

    completeRefund(id, reference) {
      const record = find(id);
      if (typeof reference !== "string" || !reference) {
        throw new LedgerError("LEDGER_INPUT_INVALID", "A refund reference is required.");
      }
      if (record.state === "refunded") {
        if (record.refund && record.refund.reference === reference) return structuredClone(record);
        throw new LedgerError("REFUND_ALREADY_COMPLETED", "Refund already completed with a different reference.");
      }
      if (!record.refund) record.refund = { payer: record.payer, amount: record.amount, asset: record.asset };
      record.refund.reference = reference;
      record.refund.completedAt = now();
      return applyTransition(record, "refunded");
    },

    get(id) {
      return structuredClone(find(id));
    },

    listByState(stateName) {
      return structuredClone(state.records.filter((r) => r.state === stateName));
    },

    events(id) {
      return structuredClone(state.events.filter((e) => e.operationId === id));
    },
  });
}

module.exports = {
  LedgerError,
  TRANSITIONS,
  createFileStore,
  createMemoryStore,
  createPaymentLedger,
};
