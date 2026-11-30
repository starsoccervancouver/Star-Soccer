"""Open the fictional Gmail draft as a mail client would and inspect its attachment."""
import sys
import base64
import json
from email import policy
from email.parser import BytesParser
from pathlib import Path

def verify_email(folder):
    from verify_parent_report_pdf import verify

    folder = Path(folder)
    message = BytesParser(policy=policy.default).parsebytes((folder / "Test Player - fictional unsent draft.eml").read_bytes())
    assert all(not part.defects for part in message.walk()), "Malformed parent email"
    assert len(message.get_all("To", [])) == 1
    assert [addr.addr_spec for addr in message["To"].addresses] == ["guardian@example.test"]
    assert all(key not in message for key in ("Cc", "Bcc", "Resent-To", "Resent-Cc", "Resent-Bcc"))
    assert message.get_content_type() == "multipart/mixed"
    assert message["Subject"] == "Test Player – Star Soccer match report"
    parts = list(message.iter_parts())
    assert len(parts) == 2, "Only a parent-facing message and one attachment are expected"
    body, attachment = parts
    assert body.get_content_type() == "text/plain" and not body.is_attachment()
    text = body.get_content()
    assert text.startswith("Hi Test Guardian,") and "Test Player" in text and "attach" in text.lower()
    assert all(term not in text.lower() for term in ("test sibling", "pilot inquiry", "example.test", "private draft", "http"))
    assert attachment.is_attachment() and attachment.get_content_type() == "application/pdf"
    filename = attachment.get_filename()
    assert filename == "Test Player - Parent match report.pdf"
    pdf_path = folder / filename
    pdf_path.write_bytes(attachment.get_payload(decode=True))
    verify(pdf_path, folder / "family-preview.json")
    print(f"Draft recipient: {message['To']}. Subject: {message['Subject']}. One PDF attachment.")


if __name__ == "__main__":
    if sys.argv[1] == "--gmail-payload":
        # Mirror Gmail's format=full response for the exact captured raw draft.
        def gmail_part(part):
            data = part.get_payload(decode=True) or b""
            return {
                "mimeType": part.get_content_type(),
                "filename": part.get_filename() or "",
                "headers": [{"name": k, "value": str(v)} for k, v in part.items()],
                "body": {"size": len(data), "data": base64.urlsafe_b64encode(data).decode().rstrip("=")},
                **({"parts": [gmail_part(child) for child in part.iter_parts()]} if part.is_multipart() else {}),
            }

        print(json.dumps(gmail_part(BytesParser(policy=policy.default).parsebytes(sys.stdin.buffer.read()))))
    else:
        verify_email(sys.argv[1])
