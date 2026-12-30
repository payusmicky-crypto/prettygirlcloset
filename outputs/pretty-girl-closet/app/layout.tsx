import type {Metadata} from "next";
import "./style.css";
export const metadata:Metadata={title:{default:"Pretty Girl Closet | The Fashion Boutique",template:"%s | Pretty Girl Closet"},description:"Discover elegant dresses, clothing, handbags and accessories at Pretty Girl Closet. Shop with delivery across Ghana."};
export default function Layout({children}:{children:React.ReactNode}){return <html lang="en"><body>{children}</body></html>}
