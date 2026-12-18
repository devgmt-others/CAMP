import { randomUUID } from 'node:crypto';

// 가격과 요금제는 클라이언트가 아닌 서버에서 결정합니다.
const PLAN = 'premium';
const AMOUNT = 10000;
const CURRENCY = 'KRW';
const ORDER_NAME = 'CAMP 유료회원 결제';

export default async function handler(request, response) {
  response.setHeader('Cache-Control', 'no-store');
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST');
    return response.status(405).json({ error: 'POST 요청만 허용됩니다.' });
  }

  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publicKey = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !publicKey || !serviceKey || !process.env.PORTONE_API_SECRET ||
      !process.env.PORTONE_STORE_ID || !process.env.PORTONE_CHANNEL_KEY) {
    console.error('결제 요청 생성에 필요한 Supabase 서버 설정이 누락되었습니다.');
    return response.status(503).json({ error: '결제 서비스를 준비하지 못했습니다.' });
  }

  const authorization = request.headers.authorization || '';
  if (!/^Bearer\s+\S+$/i.test(authorization)) {
    return response.status(401).json({ error: '로그인이 필요합니다.' });
  }

  try {
    const baseUrl = url.replace(/\/$/, '');
    // Supabase Auth에 토큰을 확인해 실제 사용자 ID를 얻습니다.
    const authResponse = await fetch(`${baseUrl}/auth/v1/user`, {
      headers: { apikey: publicKey, Authorization: authorization }
    });
    if (authResponse.status === 401 || authResponse.status === 403) {
      return response.status(401).json({ error: '로그인 세션이 유효하지 않습니다. 다시 로그인해 주세요.' });
    }
    if (!authResponse.ok) throw new Error('Supabase 사용자 확인 실패');
    const user = await authResponse.json();
    if (!user.id) throw new Error('Supabase 사용자 ID 확인 실패');

    // KPN 결제 ID 제한: 영문·숫자 32자 이내.
    const paymentId = 'camp' + randomUUID().replaceAll('-', '').slice(0, 28);
    const insertResponse = await fetch(`${baseUrl}/rest/v1/payments`, {
      method: 'POST',
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal'
      },
      body: JSON.stringify({
        user_id: user.id,
        payment_id: paymentId,
        plan: PLAN,
        expected_amount: AMOUNT,
        currency: CURRENCY,
        status: 'ready'
      })
    });
    if (!insertResponse.ok) {
      console.error('결제 요청 저장 실패:', insertResponse.status);
      return response.status(502).json({ error: '결제 요청을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.' });
    }

    return response.status(201).json({ paymentId, amount: AMOUNT, currency: CURRENCY, orderName: ORDER_NAME });
  } catch (error) {
    console.error('결제 요청 생성 실패:', error.message);
    return response.status(502).json({ error: '결제 서비스를 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.' });
  }
}
