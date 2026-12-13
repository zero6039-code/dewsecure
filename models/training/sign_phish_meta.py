import os, json, hashlib, base64
from nacl.signing import SigningKey

def main():
    private_key_hex = os.environ.get('ED25519_PRIVATE_KEY')
    if not private_key_hex:
        raise ValueError("缺少 ED25519_PRIVATE_KEY 环境变量")
    
    sk = SigningKey(bytes.fromhex(private_key_hex))
    model_path = 'extensions/chrome/src/phishscout_local.json'
    meta_path = 'extensions/chrome/src/background/phish_model_meta.json'

    with open(model_path, 'rb') as f:
        data = f.read()
    sha256 = hashlib.sha256(data).hexdigest()

    with open(model_path, 'r') as f:
        v = json.load(f).get('trainedAt', '104.20261209.0')

    msg = f'{v}:{sha256}'.encode()
    sig = base64.b64encode(sk.sign(msg).signature).decode()

    meta = {'trainedAt': v, 'sha256': sha256, 'signature': sig}
    with open(meta_path, 'w') as f:
        json.dump(meta, f, indent=2)
    print("✅ 签名完成！")

if __name__ == "__main__":
    main()
