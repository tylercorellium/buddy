import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import axios from "axios";
import { promises as fs } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { randomUUID } from "crypto";
import { getAuthFromExtra } from "../utils/getClientFromExtra";

export function registerCreateScreenshotTool(server: McpServer) {
  server.registerTool(
    "create-screenshot",
    {
      title: "Retrieve a screenshot from a Corellium instance",
      description: `
        Captures a screenshot from a Corellium device instance and saves it to a temporary file, returning the file path.

        - This tool is used to capture a screenshot of the device screen.
        - This tool can be used in coordination with the AI agents OCR capabilities to extract text or bounding boxes from the screenshot.
        `,
      inputSchema: {
        instanceId: z
          .string()
          .describe(
            "The UUID of the device instance. Use the 'list-instances' tool to find it."
          ),
        format: z
          .enum(["png", "jpg"])
          .default("png")
          .describe("The desired image format for the screenshot. Allowed values: 'png', 'jpg'. Default is 'png'."),
        scale: z
          .number()
          .int()
          .optional()
          .default(1)
          .describe(
            "The scale of the screenshot (e.g., a value of 2 means half size). Defaults to 1 (full size)."
          ),
      },
    },
    async ({
      instanceId,
      format,
      scale,
    }: {
      instanceId: string;
      format: "png" | "jpg";
      scale?: number;
    }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const params: Record<string, any> = {};
        if (scale) params.scale = scale;
        const url = `${apiHost}/api/v1/instances/${instanceId}/screenshot.${format}`;
        const response = await axios.get(url, {
          params,
          responseType: "arraybuffer",
          headers: {
            Authorization: `Bearer ${apiKey}`,
          },
        });

        // Generate a unique temporary file path
        const tempFileName = `screenshot_${instanceId}_${randomUUID()}.${format}`;
        const tempFilePath = join(tmpdir(), tempFileName);

        // Write the image data to the temporary file
        await fs.writeFile(tempFilePath, Buffer.from(response.data));

        const base64Image = Buffer.from(response.data, "binary").toString("base64");
        const mimeType = format === "jpg" ? "image/jpeg" : "image/png";
        return {
          content: [
            { type: "image", data: base64Image, mimeType },
            { type: "text", text: `Screenshot saved to temporary file: ${tempFilePath}` }
          ],
        };
      } catch (error: any) {
        console.error(error);
        return {
          content: [{ success: false, type: "text", text: JSON.stringify(error.message) }],
        };
      }
    }
  );
}
