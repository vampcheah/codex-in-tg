import { describe, expect, it } from "vitest";
import {
  approvalServerRequestId,
  buildApprovalResponse,
  buildUnsupportedRequestResponse
} from "../src/controller/approval-manager.js";
import type { ServerRequest } from "../src/generated/app-server/ServerRequest";

describe("approval response mapping", () => {
  it("maps command and file approvals to protocol decisions", () => {
    expect(buildApprovalResponse("item/commandExecution/requestApproval", "accept")).toEqual({ decision: "accept" });
    expect(buildApprovalResponse("item/commandExecution/requestApproval", "decline")).toEqual({ decision: "decline" });
    expect(buildApprovalResponse("item/fileChange/requestApproval", "cancel")).toEqual({ decision: "cancel" });
  });

  it("maps legacy approvals to legacy review decisions", () => {
    expect(buildApprovalResponse("execCommandApproval", "accept")).toEqual({ decision: "approved" });
    expect(buildApprovalResponse("applyPatchApproval", "decline")).toEqual({ decision: "denied" });
    expect(buildApprovalResponse("applyPatchApproval", "cancel")).toEqual({ decision: "abort" });
  });

  it("grants only requested permissions on accepted permission requests", () => {
    const request = {
      params: {
        permissions: {
          network: { enabled: true },
          fileSystem: null
        }
      }
    };

    expect(buildApprovalResponse("item/permissions/requestApproval", "accept", request)).toEqual({
      permissions: { network: { enabled: true } },
      scope: "turn",
      strictAutoReview: false
    });
    expect(buildApprovalResponse("item/permissions/requestApproval", "decline", request)).toEqual({
      permissions: {},
      scope: "turn",
      strictAutoReview: true
    });
  });

  it("uses protocol-shaped fallback responses for unsupported interactive requests", () => {
    expect(buildUnsupportedRequestResponse("item/tool/requestUserInput")).toEqual({
      type: "result",
      result: { answers: {} }
    });
    expect(buildUnsupportedRequestResponse("mcpServer/elicitation/request")).toEqual({
      type: "result",
      result: { action: "cancel", content: null, _meta: null }
    });
    expect(buildUnsupportedRequestResponse("account/chatgptAuthTokens/refresh" as ServerRequest["method"]).type).toBe("error");
  });

  it("preserves the original JSON-RPC request id type", () => {
    expect(approvalServerRequestId({ serverRequestId: "42", request: { id: 42 } })).toBe(42);
    expect(approvalServerRequestId({ serverRequestId: "legacy", request: {} })).toBe("legacy");
  });
});
