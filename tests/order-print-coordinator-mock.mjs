import {
  acknowledgeOrderPrintDestinationBatch,
  createEmptyOrderPrintDestinationProgress
} from '../src/services/orderPrintProgress.ts';

export class MemoryOrderPrintProgressCoordinator {
  rows = new Map();
  now = () => Date.now();
  leaseMs = 60_000;

  key(input) {
    return JSON.stringify([input.tenantId, input.orderKey, input.station, input.printerId]);
  }

  async read(input) {
    const key = this.key(input);
    let row = this.rows.get(key);
    if (!row) {
      row = { state: structuredClone(input.seedState), version: 0, leaseToken: null, leaseUntil: 0 };
      this.rows.set(key, row);
    }
    return { state: structuredClone(row.state), version: row.version };
  }

  async claim(input) {
    const row = this.rows.get(this.key(input));
    if (!row) return { status: 'conflict', state: createEmptyOrderPrintDestinationProgress(), version: 0 };
    if (row.version !== input.expectedVersion) {
      return { status: 'conflict', state: structuredClone(row.state), version: row.version };
    }
    if (row.leaseUntil > this.now() && row.leaseToken !== input.leaseToken) {
      return { status: 'busy', state: structuredClone(row.state), version: row.version };
    }

    if (!row.state.pendingBatch) {
      if (!input.pendingBatch) return { status: 'no_work', state: structuredClone(row.state), version: row.version };
      row.state = { ...row.state, pendingBatch: structuredClone(input.pendingBatch) };
    }
    row.version += 1;
    row.leaseToken = input.leaseToken;
    row.leaseUntil = this.now() + this.leaseMs;
    return {
      status: 'claimed',
      state: structuredClone(row.state),
      version: row.version,
      leaseToken: input.leaseToken
    };
  }

  async acknowledge(input) {
    const row = this.rows.get(this.key(input));
    if (!row || row.version !== input.expectedVersion || row.leaseToken !== input.leaseToken
      || row.state.pendingBatch?.printJobId !== input.printJobId) {
      return {
        status: 'conflict',
        state: row ? structuredClone(row.state) : createEmptyOrderPrintDestinationProgress(),
        version: row?.version ?? 0
      };
    }
    row.state = acknowledgeOrderPrintDestinationBatch(row.state, row.state.pendingBatch);
    row.version += 1;
    row.leaseToken = null;
    row.leaseUntil = 0;
    return { status: 'acknowledged', state: structuredClone(row.state), version: row.version };
  }

  async release(input) {
    const row = this.rows.get(this.key(input));
    if (!row || row.version !== input.expectedVersion || row.leaseToken !== input.leaseToken || !row.state.pendingBatch) {
      return {
        status: 'conflict',
        state: row ? structuredClone(row.state) : createEmptyOrderPrintDestinationProgress(),
        version: row?.version ?? 0
      };
    }
    row.version += 1;
    row.leaseToken = null;
    row.leaseUntil = 0;
    return { status: 'released', state: structuredClone(row.state), version: row.version };
  }
}
