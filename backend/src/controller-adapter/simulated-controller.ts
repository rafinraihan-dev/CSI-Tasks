import { ControllerPort, SignalMap } from '../domain';

export interface ReceivedCommand {
  junctionId: string;
  commandId: string;
  signals: SignalMap;
  receivedAt: string;
}

/** Simulates a physical PLC. In Task 3 the /controller/ack API drives its replies. */
export class SimulatedController implements ControllerPort {
  private readonly inbox: ReceivedCommand[] = [];

  sendCommand(junctionId: string, commandId: string, signals: SignalMap): void {
    this.inbox.push({
      junctionId,
      commandId,
      signals,
      receivedAt: new Date().toISOString(),
    });
  }

  getInbox(): readonly ReceivedCommand[] {
    return this.inbox;
  }
}