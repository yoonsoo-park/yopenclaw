#!/usr/bin/env python3
import sys
import json
import urllib.request
import urllib.parse
from urllib.error import HTTPError, URLError

try:
    import boto3
    from botocore.auth import SigV4Auth
    from botocore.awsrequest import AWSRequest
except ImportError:
    print('{"error": "boto3 is not available. Please ensure it is installed in the AgentCore environment."}')
    sys.exit(1)

def main():
    if len(sys.argv) < 3:
        print('{"error": "Usage: python3 gap_call.py <METHOD> <URL> [JSON_BODY_STRING]"}')
        sys.exit(1)

    method = sys.argv[1].upper()
    url = sys.argv[2]
    body = sys.argv[3] if len(sys.argv) > 3 else None

    try:
        session = boto3.Session()
        credentials = session.get_credentials()
        if not credentials:
            print('{"error": "AWS credentials not found. Ensure IAM role is attached to the container."}')
            sys.exit(1)
            
        frozen_creds = credentials.get_frozen_credentials()
        region = session.region_name or "us-east-1"
        service = "execute-api" # Assuming API Gateway for GAP

        # Prepare request for signing
        data = body.encode("utf-8") if body else None
        headers = {'Content-Type': 'application/json'} if body else {}

        request = AWSRequest(method=method, url=url, data=data, headers=headers)
        SigV4Auth(frozen_creds, service, region).add_auth(request)
        
        # Make the request using urllib
        prepared_headers = dict(request.headers)
        req = urllib.request.Request(url, data=data, headers=prepared_headers, method=method)

        with urllib.request.urlopen(req) as response:
            response_body = response.read().decode('utf-8')
            
            # Try to format as JSON if possible, otherwise pass raw text
            try:
                print(json.dumps({
                    "status": response.status,
                    "data": json.loads(response_body)
                }, indent=2))
            except json.JSONDecodeError:
                print(json.dumps({
                    "status": response.status,
                    "data": response_body
                }, indent=2))

    except HTTPError as e:
        error_body = e.read().decode('utf-8')
        print(json.dumps({
            "error": f"HTTP Error {e.code}",
            "details": error_body
        }, indent=2))
    except Exception as e:
        print(json.dumps({
            "error": str(e)
        }, indent=2))

if __name__ == "__main__":
    main()
