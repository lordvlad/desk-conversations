# Set up Deepgram

Deepgram is a cloud speech service with fast captions and speaker labels. A new account gets **$200 of free credit** and needs no credit card; the credit does not expire. With speaker labels and custom terms on, that is roughly 400 hours of captions at the price in December 2026.

You need about five minutes. Your audio is sent to Deepgram while you caption.

## 1. Create an account

Open [console.deepgram.com/signup](https://console.deepgram.com/signup) and sign up with Google, GitHub, Azure or your email address. By signing up you accept Deepgram's terms. If you already have an account, choose **Log in**.

![Deepgram sign-up page with buttons for Google, GitHub and Azure](guides/deepgram/signup.webp)

## 2. Create a key

In the Deepgram console (it is in English):

1. Choose your project in the **Projects** menu at the top left. A new account already has one.
2. Open **Settings**, then **API Keys**.
3. Select **Create a New API Key**.
4. Give it a name, for example `Desk Conversations`. The **Member** permission is enough.
5. Select **Create Key**.

## 3. Copy the key now

Copy the **key secret**, then select **Got it**. Deepgram shows it only this once. If you lose it, create a new key and delete the old one.

Treat the key like a password: whoever has it can use up your credit.

## 4. Paste it into the app

Open [Engines & keys](#/settings/engines) and choose **Deepgram**. Under **Access key**, paste the key and select **Save key**.

![The Access key field on the Deepgram card with a key pasted in and the Save key button](guides/deepgram/key-en.webp)

The first time, the app explains that the key is stored in this browser. Select **Acknowledge**. For stronger protection you can set up a passkey later under [Key vault](#/settings/vault).

The key stays on the device where you paste it, so do this on the phone or computer you caption with.

## 5. Test and start

Select **Test connection**. It plays a short sample to Deepgram, which uses a tiny bit of your credit. When it says **Connection works**, go back to the start screen and select **Start**.

If Deepgram rejects the key, copy it again without spaces, or create a new one.
