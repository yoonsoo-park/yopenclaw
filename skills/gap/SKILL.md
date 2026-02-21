---
name: gap
description: "Interact with the GAP (AWS Gen AI Platform) REST APIs. Use when: interacting with GAP tenant resources or executing GAP-specific backend actions. Handles AWS SigV4 authentication automatically using the container's IAM role."
metadata: { "openclaw": { "emoji": "☁️", "requires": { "bins": ["python3"] } } }
---

# GAP Integration Skill

Interact with the GAP (AWS Gen AI Platform) REST APIs securely using AWS SigV4.

## Overview

This skill provides a helper script to make authenticated HTTP requests to the GAP REST API. Because the OpenClaw container runs within the AWS AgentCore environment, it uses the attached IAM Execution Role to automatically sign requests to the GAP API Gateway.

## Commands

### Making an Authenticated Request

Use the provided Python script to make SigV4 signed requests. The script handles AWS credential resolution automatically.

```bash
python3 ${OPENCLAW_SKILL_DIR_GAP}/scripts/gap_call.py GET "https://api.gap.internal/v1/tenants"
```

```bash
python3 ${OPENCLAW_SKILL_DIR_GAP}/scripts/gap_call.py POST "https://api.gap.internal/v1/resources" '{"name": "test"}'
```

### Script Usage

`gap_call.py <METHOD> <URL> [JSON_BODY_STRING]`

- `METHOD`: GET, POST, PUT, DELETE, etc.
- `URL`: The full URL to the GAP API.
- `JSON_BODY_STRING`: (Optional) The JSON string payload for POST/PUT requests.

## Notes

- Ensure `AGENT_GATEWAY_URL` or the specific GAP API base URL is known or provided in the environment.
- The script uses `boto3` and AWS SigV4 to sign requests. It automatically fetches credentials from the container's environment or metadata service.
- The `agentCoreSecurityGroup` allows outbound HTTPS traffic to this API.
