export async function stripBearer(authorizationHeader: string) {
	const token: string = authorizationHeader.replace(/^Bearer\s+/i, "");

	return token;
}
