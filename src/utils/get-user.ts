import { type UserResponse, createClient } from "@supabase/supabase-js";
import { stripBearer } from "./strip-bearer.ts";

const supabaseClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

export async function getUserUsingAuthorizationHeader(authorizationHeader: string) {
	const jwt: string = await stripBearer(authorizationHeader);

	return getUserByJwt(jwt);
}

export async function getUserByJwt(jwt: string) {
	const response: UserResponse = await supabaseClient.auth.getUser(jwt);

	if (!response.data) {
		throw new Error("Data on response not found");
	}

	const user = response.data.user;

	if (!user) {
		throw new Error("User not found");
	}

	return user;
}
