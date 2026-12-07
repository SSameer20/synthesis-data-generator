import type { ReactAgent } from "langchain";

export class Agent {
  constructor(private readonly model: ReactAgent<any>) {}

  /** Sends a single user prompt and returns the final reply text. */
  async invoke(prompt: string): Promise<string> {
    const result = await this.model.invoke({
      messages: [{ role: "user", content: prompt }],
    });
    return result.messages.at(-1)?.text ?? "";
  }
}
