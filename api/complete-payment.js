export default async function handler(request, response) {
  response.setHeader('Cache-Control', 'no-store');
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST');
    return response.status(405).json({ error: 'POST 요청만 허용됩니다.' });
  }

  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publicKey = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const portoneSecret = process.env.PORTONE_API_SECRET;
  const storeId = process.env.PORTONE_STORE_ID;
  const channelKey = process.env.PORTONE_CHANNEL_KEY;
  if (!url || !publicKey || !serviceKey || !portoneSecret || !storeId || !channelKey) {
    console.error('결제 확인 서버 설정이 누락되었습니다.');
    return response.status(503).json({ error: '결제 확인 서비스를 준비하지 못했습니다.' });
  }

  const authorization = request.headers.authorization || '';
  if (!/^Bearer\s+\S+$/i.test(authorization)) {
    return response.status(401).json({ error: '로그인이 필요합니다.' });
  }
  const paymentId = request.body?.paymentId;
  if (typeof paymentId !== 'string' || !/^camp[a-f0-9]{28}$/.test(paymentId)) {
    return response.status(400).json({ error: '올바른 결제 번호가 필요합니다.' });
  }

  try {
    const baseUrl = url.replace(/\/$/, '');
    const authResponse = await fetch(`${baseUrl}/auth/v1/user`, {
      headers: { apikey: publicKey, Authorization: authorization }
    });
    if (authResponse.status === 401 || authResponse.status === 403) {
      return response.status(401).json({ error: '로그인 세션이 유효하지 않습니다. 다시 로그인해 주세요.' });
    }
    if (!authResponse.ok) throw new Error('사용자 확인 실패');
    const user = await authResponse.json();
    if (!user.id) throw new Error('사용자 ID 확인 실패');

    const serviceHeaders = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` };
    const query = new URLSearchParams({
      select: 'user_id,payment_id,expected_amount,currency,status',
      payment_id: `eq.${paymentId}`,
      user_id: `eq.${user.id}`
    });
    const orderResponse = await fetch(`${baseUrl}/rest/v1/payments?${query}`, { headers: serviceHeaders });
    if (!orderResponse.ok) throw new Error('결제 요청 조회 실패');
    const orders = await orderResponse.json();
    if (!Array.isArray(orders) || orders.length !== 1) {
      return response.status(404).json({ error: '결제 요청을 찾을 수 없습니다.' });
    }
    const order = orders[0];
    if (!['ready', 'paid'].includes(order.status)) {
      return response.status(409).json({ error: '처리할 수 없는 결제 상태입니다.' });
    }

    const paymentResponse = await fetch(`https://api.portone.io/payments/${encodeURIComponent(paymentId)}`, {
      headers: { Authorization: `PortOne ${portoneSecret}` }
    });
    if (paymentResponse.status === 404) {
      return response.status(409).json({ error: '포트원에서 결제 내역을 확인할 수 없습니다.' });
    }
    if (!paymentResponse.ok) throw new Error('포트원 결제 조회 실패');
    const payment = await paymentResponse.json();
    if (payment.id !== paymentId || payment.status !== 'PAID' ||
        payment.storeId !== storeId || payment.channel?.key !== channelKey ||
        payment.amount?.total !== order.expected_amount || payment.currency !== order.currency ||
        typeof payment.paidAt !== 'string' || !Number.isFinite(Date.parse(payment.paidAt))) {
      return response.status(409).json({ error: '결제 상태 또는 결제 정보가 주문과 일치하지 않습니다.' });
    }

    const result = await fetch(`${baseUrl}/rest/v1/rpc/complete_verified_payment`, {
      method: 'POST',
      headers: { ...serviceHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        p_payment_id: paymentId,
        p_user_id: user.id,
        p_amount: payment.amount.total,
        p_currency: payment.currency,
        p_paid_at: payment.paidAt
      })
    });
    if (!result.ok) throw new Error('검증된 결제 저장 실패');
    const outcome = await result.json();
    if (!['completed', 'already_completed'].includes(outcome)) {
      return response.status(409).json({ error: '결제 정보를 반영할 수 없습니다. 관리자에게 문의해 주세요.' });
    }
    return response.status(200).json({ status: 'paid', alreadyProcessed: outcome === 'already_completed' });
  } catch (error) {
    console.error('결제 확인 실패:', error.message);
    return response.status(502).json({ error: '결제 확인 중 문제가 발생했습니다. 결제 내역을 확인한 후 다시 시도해 주세요.' });
  }
}
