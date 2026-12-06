import { AccountId, Client, PrivateKey, TopicMessageSubmitTransaction } from "@hashgraph/sdk";
import type { MarketEvent } from "shared";
import { network, sanitize, type Env } from "./env";
import { fit, type MarketEventInput } from "./hcs";

export function hederaClient(env: Pick<Env, "OPERATOR_ID" | "OPERATOR_KEY">) {
  return Client.forName(network()).setOperator(
    AccountId.fromString(env.OPERATOR_ID),
    PrivateKey.fromStringECDSA(env.OPERATOR_KEY),
  );
}

export async function submit(client: Client, topicId: string, message: string) {
  const tx = await new TopicMessageSubmitTransaction({ topicId, message }).setMaxChunks(1).execute(client);
  const receipt = await tx.getReceipt(client);
  return Number(receipt.topicSequenceNumber);
}

interface MirrorPage {
  messages: { message: string; sequence_number: number; consensus_timestamp: string }[];
}

export async function readTopic<T>(mirrorUrl: string, topicId: string): Promise<(T & { seq: number; consensusAt: string })[]> {
  const res = await fetch(`${mirrorUrl}/api/v1/topics/${topicId}/messages?order=desc&limit=100`);
  if (!res.ok) throw new Error(`mirror ${res.status}`);
  const body = (await res.json()) as MirrorPage;
  return body.messages.flatMap((m) => {
    try {
      const value = JSON.parse(Buffer.from(m.message, "base64").toString("utf8")) as T;
      return [{ ...value, seq: m.sequence_number, consensusAt: m.consensus_timestamp }];
    } catch {
      return [];
    }
  });
}

export function createLog(client: Client, mirrorUrl: string, topicId: string) {
  return {
    post: async (event: MarketEventInput): Promise<number | null> => {
      try {
        return await submit(client, topicId, fit(event));
      } catch (error) {
        console.error(`hcs post failed: ${sanitize(error instanceof Error ? error.message : String(error))}`);
        return null;
      }
    },
    read: () => readTopic<MarketEvent>(mirrorUrl, topicId),
  };
}

export type MarketLog = ReturnType<typeof createLog>;
